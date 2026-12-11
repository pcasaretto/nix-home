use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use rusqlite::Connection;
use tempfile::TempDir;
use tiny_http::{Response, Server};

#[path = "support/bitmap.rs"]
mod bitmap;
const VALID_SRT: &str = "1\n00:00:01,000 --> 00:00:01,500\nFixture provider dialogue.\n\n2\n00:00:02,250 --> 00:00:02,900\nFixture second cue.\n";

#[derive(Clone)]
struct ArrFile {
    id: i64,
    path: PathBuf,
    episodes: Vec<(u32, u32)>,
    scene_name: String,
    release_group: Option<String>,
    edition: Option<String>,
}
#[derive(Default)]
struct FixtureState {
    requests: Vec<String>,
    sonarr_file: Option<ArrFile>,
    radarr_file: Option<ArrFile>,
    opensubtitles_response: Option<serde_json::Value>,
    legendas_tv_response: Option<serde_json::Value>,
    opensubtitles_download_link: Option<String>,
    download_ids: Vec<u64>,
    unimported_episodes: Vec<(u32, u32)>,
    bad_model: bool,
    delay_next_arr_file: bool,
    hold_model: Option<mpsc::Receiver<()>>,
    model_calls: usize,
}

struct HttpFixture {
    url: String,
    state: Arc<Mutex<FixtureState>>,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl HttpFixture {
    fn start() -> Self {
        let server = Server::http("127.0.0.1:0").expect("start HTTP fixture");
        let address = server.server_addr().to_ip().expect("fixture TCP address");
        let url = format!("http://{address}");
        let state = Arc::new(Mutex::new(FixtureState::default()));
        state
            .lock()
            .expect("fixture state")
            .opensubtitles_download_link = Some(format!("{url}/api/v1/subtitle-file"));
        let stop = Arc::new(AtomicBool::new(false));
        let worker_state = Arc::clone(&state);
        let done = Arc::clone(&stop);
        let thread = thread::spawn(move || {
            while !done.load(Ordering::Relaxed) {
                let Ok(Some(mut request)) = server.recv_timeout(Duration::from_millis(50)) else {
                    continue;
                };
                let path = request.url().to_owned();
                if endpoint(&path) == "/subtitle-file" {
                    assert!(
                        !request
                            .headers()
                            .iter()
                            .any(|h| h.field.equiv("Authorization") || h.field.equiv("Api-Key"))
                    );
                }
                let mut body = String::new();
                let _ = request.as_reader().read_to_string(&mut body);
                let (delay, hold_model) = {
                    let mut state = worker_state.lock().expect("fixture state");
                    state.requests.push(path.clone());
                    if endpoint(&path) == "/download" {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&body) {
                            if let Some(id) = value["file_id"].as_u64() {
                                state.download_ids.push(id);
                            }
                        }
                    }
                    let delay = state.delay_next_arr_file
                        && (path.starts_with("/api/v3/episodefile/")
                            || path.starts_with("/api/v3/moviefile/"));
                    if delay {
                        state.delay_next_arr_file = false;
                    }
                    let hold_model = if path == "/api/chat/completions" {
                        state.hold_model.take()
                    } else {
                        None
                    };
                    (delay, hold_model)
                };
                if delay {
                    thread::sleep(Duration::from_secs(2));
                }
                if let Some(hold) = hold_model {
                    hold.recv_timeout(Duration::from_secs(5))
                        .expect("release held model response");
                }
                let (status, response) = answer(&path, &body, &worker_state);
                let reply = if endpoint(&path) == "/download/ambiguous" {
                    Response::from_data(ambiguous_zip())
                } else {
                    Response::from_data(response.into_bytes())
                }
                .with_status_code(status);
                let _ = request.respond(reply);
            }
        });
        Self {
            url,
            state,
            stop,
            thread: Some(thread),
        }
    }

    fn add_sonarr_file(&self, id: i64, path: PathBuf, episodes: Vec<(u32, u32)>) {
        self.state.lock().expect("fixture state").sonarr_file = Some(ArrFile {
            id,
            path,
            episodes,
            scene_name: "Outlander.S01E01.WEB-DL".into(),
            release_group: Some("GRP".into()),
            edition: None,
        });
    }
    fn add_unimported_episode(&self, season: u32, episode: u32) {
        self.state
            .lock()
            .expect("fixture state")
            .unimported_episodes
            .push((season, episode));
    }

    fn set_sonarr_release(
        &self,
        scene_name: &str,
        release_group: Option<&str>,
        edition: Option<&str>,
    ) {
        let mut state = self.state.lock().expect("fixture state");
        let file = state.sonarr_file.as_mut().expect("Sonarr file fixture");
        file.scene_name = scene_name.into();
        file.release_group = release_group.map(str::to_owned);
        file.edition = edition.map(str::to_owned);
    }

    fn add_radarr_file(&self, id: i64, path: PathBuf) {
        self.state.lock().expect("fixture state").radarr_file = Some(ArrFile {
            id,
            path,
            episodes: Vec::new(),
            scene_name: "Fixture.Movie.2020".into(),
            release_group: None,
            edition: None,
        });
    }

    fn set_opensubtitles_response(&self, response: serde_json::Value) {
        self.state
            .lock()
            .expect("fixture state")
            .opensubtitles_response = Some(response);
    }

    fn set_legendas_tv_response(&self, response: serde_json::Value) {
        self.state
            .lock()
            .expect("fixture state")
            .legendas_tv_response = Some(response);
    }
    fn set_bad_model(&self) {
        self.state.lock().expect("fixture state").bad_model = true;
    }

    fn delay_next_file_lookup(&self) {
        self.state
            .lock()
            .expect("fixture state")
            .delay_next_arr_file = true;
    }

    fn hold_next_model(&self) -> mpsc::SyncSender<()> {
        let (release, hold) = mpsc::sync_channel(0);
        self.state.lock().expect("fixture state").hold_model = Some(hold);
        release
    }

    fn download_ids(&self) -> Vec<u64> {
        self.state
            .lock()
            .expect("fixture state")
            .download_ids
            .clone()
    }

    fn requests(&self) -> Vec<String> {
        self.state.lock().expect("fixture state").requests.clone()
    }

    fn model_calls(&self) -> usize {
        self.state.lock().expect("fixture state").model_calls
    }
}

impl Drop for HttpFixture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn file_json(file: &ArrFile, sonarr: bool) -> serde_json::Value {
    let mut value = serde_json::json!({
        "id": file.id,
        "path": file.path.to_string_lossy(),
        "sceneName": file.scene_name,
        "releaseGroup": file.release_group,
        "edition": file.edition,
    });
    if sonarr {
        value["seriesId"] = serde_json::json!(12);
    } else {
        value["movieId"] = serde_json::json!(34);
    }
    value
}

fn episode_rows(state: &FixtureState) -> serde_json::Value {
    let mut rows: Vec<serde_json::Value> = state.sonarr_file.as_ref().into_iter().flat_map(|file| {
        file.episodes.iter().map(move |(season, episode)| {
            serde_json::json!({ "seriesId": 12, "episodeFileId": file.id, "seasonNumber": season, "episodeNumber": episode, "tvdbId": 1000 + *episode })
        })
    }).collect();
    rows.extend(state.unimported_episodes.iter().map(|(season, episode)| {
        serde_json::json!({ "seriesId": 12, "episodeFileId": 0, "seasonNumber": season, "episodeNumber": episode, "tvdbId": 1000 + *episode })
    }));
    serde_json::Value::Array(rows)
}

fn answer(path: &str, body: &str, state: &Arc<Mutex<FixtureState>>) -> (u16, String) {
    let route = path.split('?').next().unwrap_or(path);
    let route = route.strip_prefix("/api/v1").unwrap_or(route);
    if route == "/api/chat/completions" {
        return model_response(body, state);
    }
    let guard = state.lock().expect("fixture state");
    let sonarr = guard.sonarr_file.as_ref();
    let radarr = guard.radarr_file.as_ref();
    if route == "/subtitles" {
        return guard.opensubtitles_response.as_ref().map_or_else(
            || (503, r#"{"message":"fixture provider unavailable"}"#.into()),
            |response| (200, response.to_string()),
        );
    }
    if route == "/search/tv" {
        return (
            200,
            guard
                .legendas_tv_response
                .clone()
                .unwrap_or_else(|| serde_json::json!({"tv_shows":[]}))
                .to_string(),
        );
    }
    if route == "/download" {
        return (
            200,
            serde_json::json!({"link":guard.opensubtitles_download_link.as_deref()}).to_string(),
        );
    }
    if let Some(id) = route
        .strip_prefix("/api/v3/episodefile/")
        .and_then(|id| id.parse::<i64>().ok())
    {
        return sonarr.filter(|file| file.id == id).map_or_else(
            || (404, "{}".into()),
            |file| (200, file_json(file, true).to_string()),
        );
    }
    let json = match route {
        "/api/v3/series" => {
            serde_json::json!([{"id":12,"title":"Outlander","year":2014,"tvdbId":1234}])
        }
        "/api/v3/series/12" => {
            serde_json::json!({"id":12,"title":"Outlander","year":2014,"tvdbId":1234})
        }
        "/api/v3/episode" => episode_rows(&guard),
        "/api/v3/episodefile" => {
            serde_json::Value::Array(sonarr.into_iter().map(|f| file_json(f, true)).collect())
        }
        "/api/v3/movie" => {
            serde_json::json!([{"id":34,"title":"Fixture Movie","year":2020,"tmdbId":456}])
        }
        "/api/v3/movie/34" => {
            serde_json::json!({"id":34,"title":"Fixture Movie","year":2020,"tmdbId":456})
        }
        "/api/v3/moviefile" => {
            serde_json::Value::Array(radarr.into_iter().map(|f| file_json(f, false)).collect())
        }
        "/api/v3/moviefile/202" => radarr.map(|f| file_json(f, false)).unwrap_or_default(),
        "/login" if body.contains("email") => {
            return (200, r#"{"access_token":"fixture-legendas-token"}"#.into());
        }
        "/login" => {
            return (
                200,
                r#"{"token":"fixture-opensubtitles-token","base_url":"api.opensubtitles.com"}"#
                    .into(),
            );
        }
        "/search/movie" => return (200, r#"{"movies":[]}"#.into()),
        "/download/valid85" | "/download/score80" | "/subtitle-file" => {
            return (200, VALID_SRT.into());
        }
        "/download/quota" => {
            return (
                200,
                r#"{"quota_exceeded":true,"message":"fixture quota"}"#.into(),
            );
        }
        "/download/ambiguous" => return (200, String::new()),
        _ => return (404, "{}".into()),
    };
    (200, json.to_string())
}
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & (0u32.wrapping_sub(crc & 1)));
        }
    }
    !crc
}

fn ambiguous_zip() -> Vec<u8> {
    let entries = [
        ("one.srt", VALID_SRT.as_bytes()),
        ("two.srt", VALID_SRT.as_bytes()),
    ];
    let mut archive = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = archive.len() as u32;
        let name = name.as_bytes();
        let crc = crc32(data);
        archive.extend(0x0403_4b50u32.to_le_bytes());
        for value in [20u16, 0, 0, 0, 0] {
            archive.extend(value.to_le_bytes());
        }
        archive.extend(crc.to_le_bytes());
        archive.extend((data.len() as u32).to_le_bytes());
        archive.extend((data.len() as u32).to_le_bytes());
        archive.extend((name.len() as u16).to_le_bytes());
        archive.extend(0u16.to_le_bytes());
        archive.extend(name);
        archive.extend(data);

        central.extend(0x0201_4b50u32.to_le_bytes());
        for value in [20u16, 20, 0, 0, 0, 0] {
            central.extend(value.to_le_bytes());
        }
        central.extend(crc.to_le_bytes());
        central.extend((data.len() as u32).to_le_bytes());
        central.extend((data.len() as u32).to_le_bytes());
        central.extend((name.len() as u16).to_le_bytes());
        for _ in 0..4 {
            central.extend(0u16.to_le_bytes());
        }
        central.extend(0u32.to_le_bytes());
        central.extend(offset.to_le_bytes());
        central.extend(name);
    }
    let central_offset = archive.len() as u32;
    let central_size = central.len() as u32;
    archive.extend(central);
    archive.extend(0x0605_4b50u32.to_le_bytes());
    archive.extend(0u16.to_le_bytes());
    archive.extend(0u16.to_le_bytes());
    archive.extend((entries.len() as u16).to_le_bytes());
    archive.extend((entries.len() as u16).to_le_bytes());
    archive.extend(central_size.to_le_bytes());
    archive.extend(central_offset.to_le_bytes());
    archive.extend(0u16.to_le_bytes());
    archive
}

fn model_response(body: &str, state: &Arc<Mutex<FixtureState>>) -> (u16, String) {
    let bad = {
        let mut state = state.lock().expect("fixture state");
        state.model_calls += 1;
        state.bad_model
    };
    if bad {
        return (
            200,
            r#"{"choices":[{"message":{"content":"malformed response"}}]}"#.into(),
        );
    }
    let input = serde_json::from_str::<serde_json::Value>(body).expect("chat request JSON");
    let cues: Vec<serde_json::Value> = serde_json::from_str(
        input["messages"][1]["content"]
            .as_str()
            .expect("serialized cue input"),
    )
    .expect("cue JSON");
    let pairs: Vec<serde_json::Value> = cues
        .iter()
        .map(|cue| {
            let text = match cue["id"].as_u64().unwrap_or_default() {
                1 => "Olá, mundo!",
                _ => "Até logo!",
            };
            serde_json::json!({"id":cue["id"],"text":text})
        })
        .collect();
    let content = serde_json::to_string(&pairs).expect("completion content JSON");
    let response = serde_json::json!({"choices":[{"message":{"content":content}}]}).to_string();
    (200, response)
}

struct Session {
    _temp: TempDir,
    fixture: HttpFixture,
    socket: PathBuf,
    db: PathBuf,
    credentials: PathBuf,
    tv_root: PathBuf,
    movie_root: PathBuf,
    worker: Option<Child>,
}

impl Session {
    fn start() -> Self {
        let mut session = Self::unstarted();
        session.spawn_worker();
        session
    }

    fn unstarted() -> Self {
        let temp = tempfile::tempdir().expect("temporary fixture directory");
        let root = temp.path();
        let socket = root.join("control.sock");
        let db = root.join("jobs.sqlite3");
        let credentials = root.join("credentials");
        let tv_root = root.join("tv");
        let movie_root = root.join("movies");
        fs::create_dir_all(&credentials).expect("credential directory");
        fs::create_dir_all(&tv_root).expect("TV root");
        fs::create_dir_all(&movie_root).expect("movie root");
        fs::write(credentials.join("sonarr-api-key"), "fixture-sonarr-key").expect("Sonarr key");
        fs::write(credentials.join("radarr-api-key"), "fixture-radarr-key").expect("Radarr key");
        fs::write(credentials.join("accounts"),
            r#"{"opensubtitles":{"api_key":"fixture","username":"fixture","password":"fixture"},"legendasnet":{"email":"fixture@example.test","password":"fixture"},"openwebui":{"token":"fixture"}}"#)
            .expect("accounts credential");
        let fixture = HttpFixture::start();
        Self {
            _temp: temp,
            fixture,
            socket,
            db,
            credentials,
            tv_root,
            movie_root,
            worker: None,
        }
    }

    fn spawn_worker(&mut self) {
        let child = Command::new(env!("CARGO_BIN_EXE_subs-worker"))
            .env("SUBS_SOCKET", &self.socket)
            .env("SUBS_DB", &self.db)
            .env("SUBS_SONARR_URL", &self.fixture.url)
            .env("SUBS_RADARR_URL", &self.fixture.url)
            .env("SUBS_OPENSUBTITLES_URL", &self.fixture.url)
            .env("SUBS_LEGENDASNET_URL", &self.fixture.url)
            .env("SUBS_OPENWEBUI_URL", &self.fixture.url)
            .env("SUBS_TV_ROOT", &self.tv_root)
            .env("SUBS_MOVIE_ROOT", &self.movie_root)
            .env("CREDENTIALS_DIRECTORY", &self.credentials)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("launch real worker binary");
        self.worker = Some(child);
        self.wait_until_ready();
    }

    fn wait_until_ready(&mut self) {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if self
                .worker
                .as_mut()
                .expect("worker exists")
                .try_wait()
                .expect("worker status")
                .is_some()
            {
                panic!("worker exited before becoming ready");
            }
            if self.socket.exists() {
                let output = self.hook(&[("SoNaRr_EvEnTtYpE", "Test")]);
                if output.status.success()
                    && String::from_utf8_lossy(&output.stdout).contains("ready")
                {
                    return;
                }
            }
            assert!(Instant::now() < deadline, "worker did not become ready");
            thread::sleep(Duration::from_millis(25));
        }
    }

    fn cli(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_subs"))
            .args(args)
            .env("SUBS_SOCKET", &self.socket)
            .output()
            .expect("launch real CLI binary")
    }

    fn hook(&self, vars: &[(&str, &str)]) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_subs-arr-hook"));
        command.env("SUBS_SOCKET", &self.socket);
        for (key, value) in vars {
            command.env(key, value);
        }
        command.output().expect("launch real Arr hook binary")
    }

    fn stop_worker(&mut self) {
        if let Some(mut worker) = self.worker.take() {
            let _ = worker.kill();
            let _ = worker.wait();
        }
    }

    fn wait_status(&self, kind: &str, file_id: i64, expected: &str) -> (String, String, String) {
        let deadline = Instant::now() + Duration::from_secs(25);
        loop {
            if self.db.exists() {
                if let Ok(connection) = Connection::open(&self.db) {
                    let found = connection.query_row(
                        "SELECT status, phase, reason FROM jobs WHERE kind=?1 AND file_id=?2",
                        rusqlite::params![kind, file_id],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                            ))
                        },
                    );
                    if let Ok(job) = found {
                        if job.0 == expected {
                            return job;
                        }
                        assert!(
                            !matches!(job.0.as_str(), "installed" | "covered" | "unsuccessful"),
                            "job {kind}/{file_id} ended instead of reaching {expected}: {job:?}"
                        );
                    }
                }
            }
            assert!(
                Instant::now() < deadline,
                "job {kind}/{file_id} did not reach {expected}"
            );
            thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop_worker();
    }
}
fn endpoint(path: &str) -> &str {
    let route = path.split('?').next().unwrap_or(path);
    route.strip_prefix("/api/v1").unwrap_or(route)
}

fn contains_ci(text: &str, expected: &str) -> bool {
    text.to_lowercase().contains(&expected.to_lowercase())
}
fn create_video(root: &Path, relative: &str, target_subtitle: bool) -> (PathBuf, Option<String>) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().expect("video parent")).expect("create video directory");
    let source_path = path.with_extension("source.srt");
    let source = "1\n00:00:01,000 --> 00:00:01,500\nHello there.\n\n2\n00:00:02,250 --> 00:00:02,900\nGoodbye.\n";
    fs::write(&source_path, source).expect("write embedded English subtitle source");
    let output = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=64x64:d=4",
            "-i",
        ])
        .arg(&source_path)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "1:0",
            "-t",
            "4",
            "-c:v",
            "ffv1",
            "-c:s",
            "srt",
            "-metadata:s:s:0",
            "language=eng",
            "-metadata:s:s:0",
            "title=English",
        ])
        .arg(&path)
        .output()
        .expect("run fixture ffmpeg");
    assert!(
        output.status.success(),
        "ffmpeg fixture failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    fs::remove_file(source_path).expect("remove source fixture input");
    let target = "1\n00:00:01,000 --> 00:00:01,500\nSubtitle preserved.\n\n2\n00:00:02,250 --> 00:00:02,900\nAlready covered.\n";
    if target_subtitle {
        fs::write(
            path.with_file_name(format!(
                "{}.pt-BR.srt",
                path.file_stem().unwrap().to_string_lossy()
            )),
            target,
        )
        .expect("write existing pt-BR sidecar");
    }
    (path, target_subtitle.then(|| target.to_owned()))
}
fn pad_video_for_hash(video: &Path) {
    let mut file = OpenOptions::new()
        .append(true)
        .open(video)
        .expect("open hashable fixture video");
    file.write_all(&vec![0u8; 131_072])
        .expect("pad hashable fixture video");
}
fn legendas_episode_row(
    id: u64,
    path: &str,
    release_name: &str,
    episode: u32,
    edition: Option<&str>,
    language: Option<&str>,
) -> serde_json::Value {
    let mut row = serde_json::json!({
        "id": id,
        "path": format!("/api/v1{path}?movie_id=1234&legenda_id={id}"),
        "name": "Outlander",
        "release_name": release_name,
        "season": 1,
        "episode": episode,
    });
    if let Some(edition) = edition {
        row["edition"] = serde_json::json!(edition);
    }
    if let Some(language) = language {
        row["language"] = serde_json::json!(language);
    }
    row
}

#[test]
fn opensubtitles_hash_hit_installs_before_scored_alternatives() {
    let session = Session::start();
    let (video, _) = create_video(
        &session.tv_root,
        "Outlander/Season 01/Outlander.S01E04.mkv",
        false,
    );
    pad_video_for_hash(&video);
    session
        .fixture
        .add_sonarr_file(101, video.clone(), vec![(1, 4)]);
    session
        .fixture
        .set_sonarr_release("Outlander.S01E04.WEB-DL-GRP", Some("GRP"), None);
    session.fixture.set_opensubtitles_response(serde_json::json!({
        "data": [
            {"id":"hash-row","attributes":{"moviehash_match":true,"language":"pt-BR","feature_details":{"title":"Episode title","parent_title":"Outlander","season_number":1,"episode_number":4},"files":[{"file_id":900,"file_name":"Outlander.S01E04.pt-BR.srt"}]}},
            {"id":"metadata-row","attributes":{"moviehash_match":false,"language":"pt-BR","feature_details":{"title":"Episode title","parent_title":"Outlander","season_number":1,"episode_number":4},"files":[{"file_id":901,"file_name":"Outlander.S01E04.WEB-DL-GRP"}]}}
        ]
    }));

    let imported = session.hook(&[
        ("SONARR_EVENTTYPE", "Download"),
        ("SONARR_EPISODEFILE_ID", "101"),
    ]);
    assert!(
        imported.status.success(),
        "hash import failed: {}",
        String::from_utf8_lossy(&imported.stderr)
    );
    session.wait_status("sonarr", 101, "installed");
    assert_eq!(
        session.fixture.download_ids(),
        vec![900],
        "metadata alternative downloaded despite confirmed hash hit"
    );
    let requests = session.fixture.requests();
    assert!(
        requests.iter().any(|path| path.contains("moviehash=")),
        "hash was not sent to OpenSubtitles"
    );
    assert!(
        !requests.iter().any(|path| endpoint(path) == "/search/tv"),
        "Legendas search ran after hash installation"
    );
    assert_eq!(
        session.fixture.model_calls(),
        0,
        "successful hash hit called translation"
    );
    let installed = fs::read_to_string(video.with_file_name("Outlander.S01E04.pt-BR.srt"))
        .expect("read hash-hit subtitle");
    assert!(
        installed.contains("Fixture provider dialogue."),
        "confirmed hash subtitle not installed: {installed}"
    );
}

#[test]
fn legendas_85_installs_and_rejects_contradictory_candidates() {
    let session = Session::start();
    let (video, _) = create_video(
        &session.tv_root,
        "Outlander/Season 01/Outlander.S01E01.mkv",
        false,
    );
    session
        .fixture
        .add_sonarr_file(101, video.clone(), vec![(1, 1)]);
    session
        .fixture
        .set_sonarr_release("Outlander.S01E01.WEB-DL", Some("GRP"), Some("Extended"));
    session.fixture.set_legendas_tv_response(serde_json::json!({"tv_shows":[
        legendas_episode_row(1,"/download/quota","Outlander.S01E01.WEB-DL-GRP",1,Some("Extended"),Some("pt")),
        legendas_episode_row(2,"/download/wrong-edition","Outlander.S01E01.WEB-DL-GRP",1,Some("Theatrical"),None),
        legendas_episode_row(3,"/download/partial","Outlander.S01E01.WEB-DL-GRP.forced",1,Some("Extended"),None),
        legendas_episode_row(4,"/download/wrong-episode","Outlander.S01E01.WEB-DL-GRP",2,Some("Extended"),None),
        legendas_episode_row(5,"/download/valid85","Outlander.S01E01.WEB-DL-GRP",1,Some("Extended"),None)
    ]}));

    let request = session.cli(&["search", "Outlander", "--episode", "S01E01"]);
    assert!(
        request.status.success(),
        "85-point search failed: {}",
        String::from_utf8_lossy(&request.stderr)
    );
    session.wait_status("sonarr", 101, "installed");
    let requests = session.fixture.requests();
    assert!(
        requests
            .iter()
            .any(|path| endpoint(path) == "/download/valid85"),
        "85-point candidate was not downloaded"
    );
    assert!(
        requests
            .iter()
            .any(|path| path == "/api/v1/download/valid85?movie_id=1234&legenda_id=5")
    );
    for rejected in [
        "/download/quota",
        "/download/wrong-edition",
        "/download/partial",
        "/download/wrong-episode",
    ] {
        assert!(
            !requests.iter().any(|path| endpoint(path) == rejected),
            "inadmissible candidate requested: {rejected}"
        );
    }
    assert_eq!(
        session.fixture.model_calls(),
        0,
        "accepted provider candidate unexpectedly fell back to translation"
    );
    let installed = fs::read_to_string(video.with_file_name("Outlander.S01E01.pt-BR.srt"))
        .expect("read Legendas subtitle");
    assert!(
        installed.contains("Fixture provider dialogue."),
        "Legendas candidate not installed: {installed}"
    );
    let explain = session.cli(&["explain", "Outlander"]);
    let explain = String::from_utf8_lossy(&explain.stdout);
    assert!(
        contains_ci(&explain, "Legendas.net") && contains_ci(&explain, "85"),
        "provider provenance/score missing: {explain}"
    );
}

#[test]
fn legendas_score_80_is_rejected_and_quota_or_ambiguous_archives_do_not_install() {
    let score_session = Session::start();
    let (video, _) = create_video(
        &score_session.tv_root,
        "Outlander/Season 01/Outlander.S01E01.mkv",
        false,
    );
    score_session
        .fixture
        .add_sonarr_file(101, video, vec![(1, 1)]);
    score_session
        .fixture
        .set_sonarr_release("Outlander.S01E01.1080p.x265", Some("GRP"), None);
    score_session.fixture.set_legendas_tv_response(serde_json::json!({"tv_shows":[
        legendas_episode_row(10,"/download/score80","Outlander.S01E01.1080p.x265-GRP",1,None,None)
    ]}));
    let request = score_session.cli(&["search", "Outlander", "--episode", "S01E01"]);
    assert!(request.status.success());
    score_session.wait_status("sonarr", 101, "unsuccessful");
    let explain = score_session.cli(&["explain", "Outlander"]);
    let explain = String::from_utf8_lossy(&explain.stdout);
    assert!(
        explain.contains("score 80") && explain.contains("threshold 85"),
        "80-point rejection not explained: {explain}"
    );
    assert!(
        !score_session
            .fixture
            .requests()
            .iter()
            .any(|path| endpoint(path) == "/download/score80"),
        "below-threshold result was downloaded"
    );

    let archive_session = Session::start();
    let (archive_video, _) = create_video(
        &archive_session.tv_root,
        "Outlander/Season 01/Outlander.S01E01.mkv",
        false,
    );
    archive_session
        .fixture
        .add_sonarr_file(101, archive_video.clone(), vec![(1, 1)]);
    archive_session
        .fixture
        .set_sonarr_release("Outlander.S01E01.WEB-DL", Some("GRP"), None);
    archive_session.fixture.set_legendas_tv_response(serde_json::json!({"tv_shows":[
        legendas_episode_row(11,"/download/ambiguous","Outlander.S01E01.WEB-DL-GRP",1,None,None),
        legendas_episode_row(12,"/download/quota","Outlander.S01E01.WEB-DL-GRP",1,None,None)
    ]}));
    let request = archive_session.cli(&["search", "Outlander", "--episode", "S01E01"]);
    assert!(request.status.success());
    let failed = archive_session.wait_status("sonarr", 101, "unsuccessful");
    assert!(contains_ci(&failed.2, "providers-only"));
    assert!(
        !archive_video
            .with_file_name("Outlander.S01E01.pt-BR.srt")
            .exists(),
        "quota or ambiguous archive produced a sidecar"
    );
    let requests = archive_session.fixture.requests();
    assert!(
        requests
            .iter()
            .any(|path| endpoint(path) == "/download/quota"),
        "quota JSON candidate was not checked"
    );
    assert!(
        requests
            .iter()
            .any(|path| endpoint(path) == "/download/ambiguous"),
        "ambiguous archive candidate was not checked"
    );
    let explain = archive_session.cli(&["explain", "Outlander"]);
    let explain = String::from_utf8_lossy(&explain.stdout);
    assert!(
        contains_ci(&explain, "JSON") || contains_ci(&explain, "quota"),
        "quota response was not explained: {explain}"
    );
    assert!(
        contains_ci(&explain, "ambiguous subtitle members"),
        "ambiguous archive rejection not explained: {explain}"
    );
    assert_eq!(archive_session.fixture.model_calls(), 0);
}

#[test]
fn idle_worker_and_explain_are_trigger_only_and_read_only() {
    let mut session = Session::unstarted();
    let (video, _) = create_video(
        &session.tv_root,
        "Outlander/Season 01/Outlander.S01E01.mkv",
        false,
    );
    session.fixture.add_sonarr_file(101, video, vec![(1, 1)]);
    session.fixture.add_unimported_episode(1, 2);
    session.spawn_worker();
    let radarr_test = session.hook(&[("RADARR_EVENTTYPE", "Test")]);
    assert!(
        radarr_test.status.success(),
        "Radarr Test failed: {}",
        String::from_utf8_lossy(&radarr_test.stderr)
    );
    assert!(String::from_utf8_lossy(&radarr_test.stdout).contains("ready"));
    assert!(
        session.fixture.requests().is_empty(),
        "startup/Test made HTTP requests"
    );

    let output = session.cli(&["explain", "Outlander"]);
    assert!(
        output.status.success(),
        "explain failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let explanation = String::from_utf8_lossy(&output.stdout);
    assert!(
        contains_ci(&explanation, "Outlander"),
        "missing title: {explanation}"
    );
    assert!(
        contains_ci(&explanation, "no video"),
        "missing no-video state for the unimported episode: {explanation}"
    );
    assert!(
        contains_ci(&explanation, "missing full pt-BR"),
        "existing episode was not inspected for pt-BR: {explanation}"
    );
    assert!(
        contains_ci(&explanation, "not requested"),
        "missing request state: {explanation}"
    );
    let requests = session.fixture.requests();
    assert!(
        requests.iter().any(|path| path == "/api/v3/series"),
        "explain did not query Sonarr catalog"
    );
    assert!(
        requests.iter().all(|path| !matches!(
            endpoint(path),
            "/subtitles" | "/search/tv" | "/search/movie" | "/api/chat/completions"
        )),
        "read-only explain contacted a provider or model"
    );
}

#[test]
fn providers_only_backlog_can_be_promoted_and_translation_preserves_times() {
    let session = Session::start();
    let (video, _) = create_video(
        &session.tv_root,
        "Outlander/Season 01/Outlander.S01E01.mkv",
        false,
    );
    session
        .fixture
        .add_sonarr_file(101, video.clone(), vec![(1, 1)]);

    let providers_only = session.cli(&["search", "Outlander"]);
    assert!(
        providers_only.status.success(),
        "search failed: {}",
        String::from_utf8_lossy(&providers_only.stderr)
    );
    let output = String::from_utf8_lossy(&providers_only.stdout);
    assert!(
        contains_ci(&output, "providers-only"),
        "missing providers-only permission: {output}"
    );
    let first = session.wait_status("sonarr", 101, "unsuccessful");
    assert!(
        contains_ci(&first.2, "providers-only"),
        "providers-only terminal reason missing: {first:?}"
    );
    let initial_requests = session.fixture.requests();
    assert!(
        initial_requests
            .iter()
            .any(|path| endpoint(path) == "/subtitles"),
        "OpenSubtitles fixture was not contacted"
    );
    assert!(
        initial_requests
            .iter()
            .any(|path| endpoint(path) == "/search/tv"),
        "Legendas miss fixture was not contacted"
    );
    assert_eq!(
        session.fixture.model_calls(),
        0,
        "providers-only backlog called Open WebUI"
    );

    let permitted = session.cli(&["search", "Outlander", "--episode", "S01E01", "--translate"]);
    assert!(
        permitted.status.success(),
        "translation retry failed: {}",
        String::from_utf8_lossy(&permitted.stderr)
    );
    assert!(contains_ci(
        &String::from_utf8_lossy(&permitted.stdout),
        "translation permitted"
    ));
    session.wait_status("sonarr", 101, "installed");
    assert_eq!(
        session.fixture.model_calls(),
        1,
        "expected one successful translation call"
    );
    let installed = fs::read_to_string(video.with_file_name("Outlander.S01E01.pt-BR.srt"))
        .expect("read installed translation");
    assert!(
        installed.contains("Olá, mundo!"),
        "translated dialogue missing: {installed}"
    );
    assert!(
        installed.contains("00:00:01,000 --> 00:00:01,500"),
        "first source timing changed: {installed}"
    );
    assert!(
        installed.contains("00:00:02,250 --> 00:00:02,900"),
        "second source timing changed: {installed}"
    );
    let explanation = session.cli(&["explain", "Outlander"]);
    let explanation = String::from_utf8_lossy(&explanation.stdout);
    assert!(
        contains_ci(&explanation, "installed") && contains_ci(&explanation, "pt-BR"),
        "durable explanation missing installed decision: {explanation}"
    );
    let requests = session.fixture.requests();
    let redelivery = session.hook(&[
        ("SONARR_EVENTTYPE", "Download"),
        ("SONARR_EPISODEFILE_ID", "101"),
    ]);
    assert!(redelivery.status.success());
    assert!(contains_ci(
        &String::from_utf8_lossy(&redelivery.stdout),
        "already processed"
    ));
    assert_eq!(session.fixture.requests(), requests);
    assert_eq!(
        fs::read_to_string(video.with_extension("pt-BR.srt")).unwrap(),
        installed
    );
}

#[test]
fn arr_downloads_are_deduplicated_and_existing_coverage_is_untouched() {
    let session = Session::start();
    let (tv, _) = create_video(
        &session.tv_root,
        "Outlander/Season 01/Outlander.S01E02.mkv",
        false,
    );
    session
        .fixture
        .add_sonarr_file(101, tv.clone(), vec![(1, 2)]);
    session.fixture.set_bad_model();
    let first = session.hook(&[
        ("sOnArR_eVeNtTyPe", "dOwNlOaD"),
        ("SONARR_EPISODEFILE_ID", "101"),
        ("Sonarr_Release_Title", "Outlander.S01E02.Release"),
    ]);
    assert!(
        first.status.success(),
        "Sonarr Download failed: {}",
        String::from_utf8_lossy(&first.stderr)
    );
    assert!(contains_ci(
        &String::from_utf8_lossy(&first.stdout),
        "translation permitted"
    ));
    let failed = session.wait_status("sonarr", 101, "unsuccessful");
    assert!(
        contains_ci(&failed.2, "open webui") || contains_ci(&failed.2, "translated cues"),
        "bad model response not recorded: {failed:?}"
    );
    assert!(
        !tv.with_file_name("Outlander.S01E02.pt-BR.srt").exists(),
        "invalid model output published a sidecar"
    );
    assert_eq!(
        session.fixture.model_calls(),
        2,
        "malformed response should receive one retry"
    );

    let duplicate = session.hook(&[
        ("SONARR_EVENTTYPE", "Download"),
        ("SONARR_EPISODEFILE_ID", "101"),
    ]);
    assert!(duplicate.status.success());
    assert!(contains_ci(
        &String::from_utf8_lossy(&duplicate.stdout),
        "already processed"
    ));

    let (movie, target) =
        create_video(&session.movie_root, "Fixture Movie/Fixture.Movie.mkv", true);
    let target_path = movie.with_file_name("Fixture.Movie.pt-BR.srt");
    let existing = fs::read_to_string(&target_path).expect("read pre-existing subtitle");
    assert_eq!(Some(existing.clone()), target);
    session.fixture.add_radarr_file(202, movie);
    let requests_before_radarr = session.fixture.requests().len();
    let radarr = session.hook(&[
        ("RADARR_EVENTTYPE", "Download"),
        ("RADARR_MOVIEFILE_ID", "202"),
    ]);
    assert!(
        radarr.status.success(),
        "Radarr Download failed: {}",
        String::from_utf8_lossy(&radarr.stderr)
    );
    session.wait_status("radarr", 202, "covered");
    assert_eq!(
        fs::read_to_string(&target_path).expect("re-read existing subtitle"),
        existing,
        "operator subtitle was overwritten"
    );
    let after_radarr = session.fixture.requests();
    assert!(
        after_radarr[requests_before_radarr..]
            .iter()
            .all(|path| !matches!(
                endpoint(path),
                "/subtitles" | "/search/movie" | "/api/chat/completions"
            )),
        "existing pt-BR coverage spent provider/model calls"
    );
    assert_eq!(
        session.fixture.model_calls(),
        2,
        "existing coverage triggered translation"
    );
}

#[test]
fn queued_import_is_recovered_after_worker_restart() {
    let mut session = Session::start();
    let (video, _) = create_video(
        &session.tv_root,
        "Outlander/Season 01/Outlander.S01E03.mkv",
        false,
    );
    session
        .fixture
        .add_sonarr_file(101, video.clone(), vec![(1, 3)]);
    session.fixture.delay_next_file_lookup();
    let queued = session.hook(&[
        ("SONARR_EVENTTYPE", "Download"),
        ("SONARR_EPISODEFILE_ID", "101"),
    ]);
    assert!(
        queued.status.success(),
        "Sonarr import failed: {}",
        String::from_utf8_lossy(&queued.stderr)
    );
    assert!(contains_ci(
        &String::from_utf8_lossy(&queued.stdout),
        "queued"
    ));
    let deadline = Instant::now() + Duration::from_secs(5);
    while !session
        .fixture
        .requests()
        .iter()
        .any(|path| path == "/api/v3/episodefile/101")
    {
        assert!(
            Instant::now() < deadline,
            "worker never began queued import"
        );
        thread::sleep(Duration::from_millis(20));
    }
    session.stop_worker();
    session.spawn_worker();
    session.wait_status("sonarr", 101, "installed");
    let subtitle = fs::read_to_string(video.with_file_name("Outlander.S01E03.pt-BR.srt"))
        .expect("recovered job installed output");
    assert!(
        subtitle.contains("00:00:01,000 --> 00:00:01,500"),
        "recovered output lost source timings: {subtitle}"
    );
}

#[test]
fn reused_video_path_rejects_stale_inflight_work_and_existing_managed_sidecar() {
    let session = Session::start();
    let (video, _) = create_video(&session.tv_root, "Outlander/Outlander.S01E04.mkv", false);
    let (upgrade, _) = create_video(&session.tv_root, "upgrades/first.mkv", false);
    let (second_upgrade, _) = create_video(&session.tv_root, "upgrades/second.mkv", false);
    let sidecar = video.with_extension("pt-BR.srt");
    session
        .fixture
        .add_sonarr_file(101, video.clone(), vec![(1, 4)]);
    let release = session.fixture.hold_next_model();
    let trigger = |id| {
        session.hook(&[
            ("SONARR_EVENTTYPE", "Download"),
            ("SONARR_EPISODEFILE_ID", id),
        ])
    };
    assert!(trigger("101").status.success());
    let deadline = Instant::now() + Duration::from_secs(5);
    while !session
        .fixture
        .requests()
        .iter()
        .any(|route| route == "/api/chat/completions")
    {
        assert!(Instant::now() < deadline, "job did not reach Open WebUI");
        thread::sleep(Duration::from_millis(10));
    }
    let ping = session.hook(&[("SONARR_EVENTTYPE", "Test")]);
    assert!(
        ping.status.success(),
        "control socket blocked by provider I/O"
    );
    assert_eq!(
        fs::metadata(&session.socket).unwrap().permissions().mode() & 0o777,
        0o660
    );
    fs::rename(upgrade, &video).unwrap();
    session
        .fixture
        .add_sonarr_file(102, video.clone(), vec![(1, 4)]);
    release.send(()).unwrap();
    let stale = session.wait_status("sonarr", 101, "unsuccessful");
    assert!(stale.2.contains("video changed"), "{stale:?}");
    assert!(
        !sidecar.exists(),
        "installed subtitles for the replaced video"
    );

    assert!(trigger("102").status.success());
    session.wait_status("sonarr", 102, "installed");
    let installed = fs::read(&sidecar).unwrap();
    let model_calls = session.fixture.model_calls();
    fs::rename(second_upgrade, &video).unwrap();
    session.fixture.add_sonarr_file(103, video, vec![(1, 4)]);
    assert!(trigger("103").status.success());
    let conflict = session.wait_status("sonarr", 103, "unsuccessful");
    assert!(
        conflict.2.contains("stale sidecar conflict"),
        "{conflict:?}"
    );
    assert_eq!(fs::read(&sidecar).unwrap(), installed);
    assert_eq!(session.fixture.model_calls(), model_calls);
    let explain = session.cli(&["explain", "Outlander"]);
    assert!(String::from_utf8_lossy(&explain.stdout).contains("stale sidecar conflict"));
}

#[test]
fn foreign_bitmap_is_not_translated_and_target_bitmap_prevents_search() {
    let session = Session::start();
    let foreign = bitmap::bitmap_video(&session.tv_root, "eng", "English", "0");
    session
        .fixture
        .add_sonarr_file(101, foreign.clone(), vec![(1, 1)]);
    let trigger = |id| {
        session.hook(&[
            ("SONARR_EVENTTYPE", "Download"),
            ("SONARR_EPISODEFILE_ID", id),
        ])
    };
    assert!(trigger("101").status.success());
    let failed = session.wait_status("sonarr", 101, "unsuccessful");
    assert!(failed.2.contains("image-only"), "{failed:?}");
    assert!(!foreign.with_extension("pt-BR.srt").exists());
    assert_eq!(session.fixture.model_calls(), 0);

    let target = bitmap::bitmap_video(&session.tv_root, "por", "Brazilian Portuguese", "0");
    session
        .fixture
        .add_sonarr_file(102, target.clone(), vec![(1, 2)]);
    let searched = session
        .fixture
        .requests()
        .iter()
        .filter(|path| endpoint(path) == "/subtitles")
        .count();
    assert!(trigger("102").status.success());
    session.wait_status("sonarr", 102, "covered");
    assert!(!target.with_extension("pt-BR.srt").exists());
    assert_eq!(
        session
            .fixture
            .requests()
            .iter()
            .filter(|path| endpoint(path) == "/subtitles")
            .count(),
        searched
    );
    assert_eq!(session.fixture.model_calls(), 0);
}
