use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    os::unix::{
        fs::{FileTypeExt, OpenOptionsExt, PermissionsExt},
        net::UnixListener,
    },
    path::Path,
    sync::{
        Arc,
        mpsc::{self, Receiver, SyncSender, TrySendError},
    },
    thread,
};

use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, TransactionBehavior};

use crate::{
    arr::{Kind, Owner, Video},
    config::{self, Config},
    control::{self, Request},
    media::{self, Cue, Identity, Inspection},
    providers::Providers,
    store::{self, Job},
    translate,
};

pub fn run() -> Result<()> {
    let config = Arc::new(Config::load()?);
    let socket = config::socket();
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(config.db.with_extension("lock"))
        .context("opening subtitle worker lock")?;
    lock.try_lock()
        .context("another subtitle worker owns this state directory")?;
    let db = store::connect(&config.db)?;
    store::init(&db)?;
    store::recover(&db, None)?;
    store::resume(&db)?;
    let providers = Providers::new()?;
    match socket.symlink_metadata() {
        Ok(m) if m.file_type().is_socket() => fs::remove_file(&socket)?,
        Ok(_) => bail!(
            "control path exists and is not a socket: {}",
            socket.display()
        ),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    let listener = UnixListener::bind(&socket).context("binding subtitle control socket")?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o660))?;
    let (wake, queue) = mpsc::sync_channel(1);
    let work_config = Arc::clone(&config);
    thread::Builder::new()
        .name("subtitle-jobs".into())
        .spawn(move || {
            if let Err(e) = work(&work_config, db, providers, &queue) {
                eprintln!("subtitle worker stopped: {e:#}");
                std::process::exit(1);
            }
        })?;
    for stream in listener.incoming() {
        let stream = stream?;
        let config = Arc::clone(&config);
        let wake = wake.clone();
        thread::Builder::new()
            .name("subtitle-control".into())
            .spawn(move || {
                if let Err(e) = control::serve(stream, |request| handle(&config, &wake, request)) {
                    eprintln!("subtitle control connection: {e:#}");
                }
            })?;
    }
    Ok(())
}

fn work(
    config: &Config,
    mut db: Connection,
    mut providers: Providers,
    queue: &Receiver<()>,
) -> Result<()> {
    loop {
        while let Some(job) = store::next(&mut db)? {
            if let Err(e) = process(config, &mut db, &mut providers, &job) {
                if !store::recover(&db, Some(job.id))? {
                    let phase = store::lookup(&db, job.kind, job.file_id)?
                        .context("active job is missing")?
                        .phase;
                    store::finish(&db, job.id, "unsuccessful", &phase, &format!("{e:#}"))?;
                }
            }
        }
        queue.recv()?;
    }
}

fn wake_worker(wake: &SyncSender<()>) -> Result<()> {
    match wake.try_send(()) {
        Ok(()) | Err(TrySendError::Full(())) => Ok(()),
        Err(TrySendError::Disconnected(())) => {
            bail!("subtitle job worker stopped; committed requests resume on restart")
        }
    }
}

fn coordinates((season, episode): (u32, u32)) -> String {
    format!("S{season:02}E{episode:02}")
}

fn video_label(video: &Video) -> String {
    if video.episodes.is_empty() {
        format!("{} file {}", video.kind, video.file_id)
    } else {
        let episodes: Vec<_> = video.episodes.iter().copied().map(coordinates).collect();
        format!(
            "{} ({} file {})",
            episodes.join("+"),
            video.kind,
            video.file_id
        )
    }
}

fn select(config: &Config, selector: &str) -> Result<Vec<(Kind, Owner)>> {
    let selector = selector.trim();
    ensure!(!selector.is_empty(), "title or typed ID is required");
    if let Some((prefix, id)) = selector.split_once(':')
        && let Ok(kind) = prefix.parse::<Kind>()
    {
        let id = id
            .parse::<i64>()
            .context("typed selector requires a positive ID")?;
        ensure!(id > 0, "typed selector requires a positive ID");
        return Ok(config
            .arr(kind)?
            .owner(id)?
            .into_iter()
            .map(|owner| (kind, owner))
            .collect());
    }
    let mut matches = Vec::new();
    let mut errors = Vec::new();
    for kind in [Kind::Sonarr, Kind::Radarr] {
        match config.arr(kind).and_then(|arr| arr.select(selector)) {
            Ok(owners) => matches.extend(owners.into_iter().map(|owner| (kind, owner))),
            Err(error) => errors.push(format!("{kind}: {error:#}")),
        }
    }
    if !errors.is_empty() {
        bail!(
            "cannot resolve an exact title across both Arr catalogs: {}; use a typed selector",
            errors.join("; ")
        );
    }
    matches.sort_by_key(|(kind, owner)| (kind.to_string(), owner.id));
    Ok(matches)
}

fn handle(config: &Config, wake: &SyncSender<()>, request: Request) -> Result<Vec<String>> {
    let (selector, search) = match request {
        Request::Ping => return Ok(vec!["ready".into()]),
        Request::Import {
            kind,
            file_id,
            scene,
        } => {
            let mut db = store::connect(&config.db)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let reply = store::enqueue(&tx, kind, file_id, scene.as_deref(), true, false)?;
            tx.commit()?;
            wake_worker(wake)?;
            return Ok(vec![reply]);
        }
        Request::Explain { selector } => (selector, None),
        Request::Search {
            selector,
            episode,
            translate,
        } => (selector, Some((episode, translate))),
    };
    let mut matches = select(config, &selector)?;
    if matches.is_empty() {
        return Ok(vec![format!("No Arr title matches {selector:?}")]);
    }
    if matches.len() != 1 {
        let mut lines = vec![format!("Ambiguous title {selector:?}; use a typed ID:")];
        lines.extend(
            matches
                .into_iter()
                .map(|(kind, owner)| format!("  {kind}:{} {}", owner.id, owner.title)),
        );
        return Ok(lines);
    }
    let (kind, owner) = matches.pop().unwrap();
    if kind == Kind::Radarr && search.is_some_and(|(ep, _)| ep.is_some()) {
        bail!("--episode requires a Sonarr series");
    }
    let mut inventory = config.arr(kind)?.library(&owner)?;
    inventory
        .files
        .sort_by(|a, b| a.episodes.cmp(&b.episodes).then(a.file_id.cmp(&b.file_id)));
    let typed = format!("{kind}:{}", owner.id);
    let mut lines = vec![format!("{} ({typed})", owner.title)];
    let mut db = store::connect(&config.db)?;
    if let Some((episode, translate)) = search {
        let mut videos = Vec::new();
        let mut matched = false;
        for video in inventory.files {
            if episode.is_some_and(|ep| !video.episodes.contains(&ep)) {
                continue;
            }
            matched = true;
            match media::resolve(config.root(kind), &video.path) {
                Ok(Some(_)) => videos.push(video),
                Ok(None) => {
                    lines.push(format!("{}: no video; path is absent", video_label(&video)))
                }
                Err(e) => lines.push(format!("{}: cannot use video; {e:#}", video_label(&video))),
            }
        }
        if let Some(episode) = episode {
            if !matched {
                lines.push(format!(
                    "{}: no video; no imported file for this episode",
                    coordinates(episode)
                ));
            }
        } else {
            lines.extend(inventory.missing);
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for video in &videos {
            lines.push(store::enqueue(
                &tx,
                kind,
                video.file_id,
                video.release.as_deref(),
                translate,
                true,
            )?);
        }
        tx.commit()?;
        if !videos.is_empty() {
            wake_worker(wake)?;
        }
        lines.push(format!(
            "{} imported file(s) submitted; {}",
            videos.len(),
            if translate {
                "translation permitted"
            } else {
                "providers-only"
            }
        ));
    } else {
        if inventory.missing.is_empty() && inventory.files.is_empty() {
            lines.push("no video; no imported file".into());
        }
        lines.extend(inventory.missing);
        for video in inventory.files {
            explain_video(config, &db, &video, &typed, &mut lines)?;
        }
    }
    Ok(lines)
}

fn inspect(db: &Connection, video: &Video, path: &Path, identity: Identity) -> Result<Inspection> {
    let final_path = media::final_path(path)?;
    ensure!(
        !store::stale(db, &final_path, identity)?,
        "stale sidecar conflict: {}; subtitle was installed for a different video. Review and move it manually before retrying",
        final_path.display()
    );
    let inspection = media::inspect(path, video.original_language.as_deref(), None)?;
    if inspection.coverage.is_none() {
        ensure_unoccupied(&final_path)?;
    }
    Ok(inspection)
}

fn explain_video(
    config: &Config,
    db: &Connection,
    video: &Video,
    typed: &str,
    lines: &mut Vec<String>,
) -> Result<()> {
    let label = video_label(video);
    let job = store::lookup(db, video.kind, video.file_id)?;
    let path = match media::resolve(config.root(video.kind), &video.path) {
        Ok(Some(path)) => Some(path),
        Ok(None) => {
            lines.push(format!("{label}: no video; path is absent"));
            None
        }
        Err(e) => {
            lines.push(format!("{label}: cannot use video; {e:#}"));
            None
        }
    };
    let Some(path) = path else {
        if let Some(job) = &job {
            lines.push(format!(
                "  last request: {} at {}; {}",
                job.status, job.updated_at, job.reason
            ));
        }
        return Ok(());
    };
    let coverage =
        match media::identity(&path).and_then(|identity| inspect(db, video, &path, identity)) {
            Ok(info) => {
                let coverage = info.coverage.is_some();
                if let Some(track) = info.coverage {
                    lines.push(format!("{label}: full pt-BR already present; {track}"));
                } else {
                    lines.push(format!("{label}: missing full pt-BR"));
                }
                lines.extend(info.notes.into_iter().map(|note| format!("  {note}")));
                Some(coverage)
            }
            Err(e) => {
                lines.push(format!("{label}: cannot establish pt-BR coverage; {e:#}"));
                None
            }
        };
    if let Some(job) = &job {
        lines.push(format!(
            "  job {}: {}, phase {}, at {}{}",
            job.id,
            job.status,
            job.phase,
            job.updated_at,
            if job.reason.is_empty() {
                String::new()
            } else {
                format!("; {}", job.reason)
            }
        ));
        lines.extend(job.notes.iter().map(|note| format!("  {note}")));
    } else if coverage != Some(true) {
        lines.push("  not requested; no import notification or explicit request recorded".into());
    }
    if coverage != Some(true) && job.as_ref().is_none_or(|j| j.status == "unsuccessful") {
        let episode = video
            .episodes
            .first()
            .map(|ep| format!(" --episode {}", coordinates(*ep)))
            .unwrap_or_default();
        let action = format!("subs search {typed}{episode}");
        let condition = if coverage.is_none() {
            "after resolving the conflict or inspection error"
        } else {
            "providers-only"
        };
        lines.push(format!(
            "  next ({condition}): {action}; add --translate to authorize local-source translation"
        ));
    }
    Ok(())
}

fn process(
    config: &Config,
    db: &mut Connection,
    providers: &mut Providers,
    job: &Job,
) -> Result<()> {
    let video = config
        .arr(job.kind)?
        .file(job.file_id, job.scene.as_deref())?
        .context("stale work: Arr file was deleted or no longer exists")?;
    let path = media::resolve(config.root(job.kind), &video.path)?
        .context("stale work: video path is absent")?;
    let id = media::identity(&path)?;
    store::observe(db, job.id, id)?;
    store::phase(db, job.id, "checking coverage")?;
    let inspection = inspect(db, &video, &path, id)?;
    for note in &inspection.notes {
        store::note(db, job.id, note)?;
    }
    if let Some(track) = inspection.coverage {
        return store::cover(db, job.id, &format!("full pt-BR already present; {track}"));
    }
    store::phase(db, job.id, "checking providers")?;
    if let Some(error) = &config.accounts_error {
        store::note(db, job.id, error)?;
    }
    if providers.find(
        &config.accounts,
        &video,
        &path,
        config.threshold,
        |note| store::note(db, job.id, &note),
        |cues, provenance| publish(db, job, config, &video, &path, id, &cues, &provenance),
    )? {
        return Ok(());
    }
    if !store::start_translation(db, job.id)? {
        return Ok(());
    }
    unchanged(config, &video, &path, id)?;
    let current = inspect(db, &video, &path, id)?;
    if let Some(track) = current.coverage {
        return store::cover(db, job.id, &format!("full pt-BR already present; {track}"));
    }
    store::phase(db, job.id, "extracting local text cues")?;
    let mut selected = None;
    for source in &current.sources {
        let label = source.label();
        match source.cues(&path) {
            Ok(cues) => {
                selected = Some((label, cues));
                break;
            }
            Err(e) => store::note(
                db,
                job.id,
                &format!("cannot use local subtitle {label}: {e:#}"),
            )?,
        }
    }
    let (label, cues) = selected.with_context(|| {
        if !current.sources.is_empty() {
            "no local dialogue tracks could be decoded"
        } else if current
            .notes
            .iter()
            .any(|note| note.starts_with("non-target image subtitle"))
        {
            "image-only foreign subtitles; no eligible local text source"
        } else {
            "no eligible local foreign dialogue subtitle"
        }
    })?;
    store::note(
        db,
        job.id,
        &format!(
            "translation source {label}; Open WebUI model {}",
            config.model
        ),
    )?;
    unchanged(config, &video, &path, id)?;
    store::phase(db, job.id, "translating via Open WebUI")?;
    let token = config
        .accounts
        .openwebui
        .as_ref()
        .and_then(|a| a.token.as_deref());
    let translated = translate::translate(
        db,
        job.id,
        &config.webui,
        &config.model,
        token,
        &label,
        cues,
    )?;
    publish(
        db,
        job,
        config,
        &video,
        &path,
        id,
        &translated,
        &format!("translation from {label} via {}", config.model),
    )?;
    Ok(())
}

fn ensure_unoccupied(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).with_context(|| format!("checking sidecar path {}", path.display())),
        Ok(_) => bail!(
            "sidecar conflict: {} is not verified full pt-BR; review it manually",
            path.display()
        ),
    }
}

fn unchanged(config: &Config, video: &Video, path: &Path, id: Identity) -> Result<()> {
    let resolved = media::resolve(config.root(video.kind), &video.path)?;
    ensure!(
        resolved.as_deref() == Some(path) && media::identity(path)? == id,
        "stale work: video changed or disappeared while processing"
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn publish(
    db: &Connection,
    job: &Job,
    config: &Config,
    video: &Video,
    path: &Path,
    id: Identity,
    cues: &[Cue],
    provenance: &str,
) -> Result<bool> {
    store::phase(db, job.id, "validating and publishing")?;
    let final_path = media::final_path(path)?;
    unchanged(config, video, path, id)?;
    let inspection = inspect(db, video, path, id)?;
    if let Some(track) = inspection.coverage {
        store::cover(
            db,
            job.id,
            &format!("full pt-BR appeared during processing; {track}"),
        )?;
        return Ok(true);
    }
    let subtitle = media::render(cues)?;
    let mut temp = tempfile::Builder::new()
        .prefix(".subtitle-manager-")
        .tempfile_in(path.parent().context("video has no directory")?)?;
    temp.write_all(subtitle.as_bytes())?;
    temp.as_file()
        .set_permissions(fs::Permissions::from_mode(0o644))?;
    temp.as_file().sync_all()?;
    unchanged(config, video, path, id)?;
    let sidecar = media::identity(temp.path())?;
    store::stage(
        db,
        job.id,
        &final_path,
        id,
        temp.path(),
        sidecar,
        provenance,
    )?;
    fs::hard_link(temp.path(), &final_path).map_err(|e| {
        if e.kind() == ErrorKind::AlreadyExists {
            anyhow::anyhow!(
                "sidecar conflict: {} already exists; left untouched",
                final_path.display()
            )
        } else {
            anyhow::Error::new(e).context("publishing subtitle without replacement")
        }
    })?;
    ensure!(
        store::recover(db, Some(job.id))?,
        "published subtitle disappeared before it could be recorded"
    );
    Ok(true)
}
