use std::{collections::BTreeMap, fmt, path::PathBuf, str::FromStr, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use reqwest::{StatusCode, Url, blocking::Client, header};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Sonarr,
    Radarr,
}

impl Kind {
    fn owner_resource(self) -> &'static str {
        match self {
            Self::Sonarr => "series",
            Self::Radarr => "movie",
        }
    }

    fn file_resource(self) -> &'static str {
        match self {
            Self::Sonarr => "episodefile",
            Self::Radarr => "moviefile",
        }
    }
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Sonarr => "sonarr",
            Self::Radarr => "radarr",
        })
    }
}

impl FromStr for Kind {
    type Err = anyhow::Error;
    fn from_str(s: &str) -> Result<Self> {
        match s.to_ascii_lowercase().as_str() {
            "sonarr" => Ok(Self::Sonarr),
            "radarr" => Ok(Self::Radarr),
            _ => bail!("unknown Arr kind: {s}"),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Video {
    pub kind: Kind,
    pub file_id: i64,
    pub owner_id: i64,
    pub title: String,
    pub year: Option<u32>,
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<u64>,
    pub tvdb_id: Option<u64>,
    pub episode_tvdb_id: Option<u64>,
    pub episodes: Vec<(u32, u32)>,
    pub path: PathBuf,
    pub release: Option<String>,
    pub release_group: Option<String>,
    pub quality: Option<String>,
    pub edition: Option<String>,
    pub original_language: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Owner {
    pub id: i64,
    pub title: String,
    year: Option<u32>,
    imdb_id: Option<String>,
    tmdb_id: Option<i64>,
    tvdb_id: Option<i64>,
    original_language: Option<Named>,
}

pub struct Library {
    pub files: Vec<Video>,
    pub missing: Vec<String>,
}

pub struct Arr {
    kind: Kind,
    base: String,
    client: Client,
}

impl Arr {
    pub fn new(kind: Kind, base: &str, key: String) -> Result<Self> {
        let url = Url::parse(base).context("invalid Arr URL")?;
        ensure!(
            url.scheme() == "http"
                && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none(),
            "Arr URL must be loopback HTTP without credentials or query"
        );
        let mut headers = header::HeaderMap::new();
        let mut key = header::HeaderValue::from_str(&key).context("invalid Arr API key")?;
        key.set_sensitive(true);
        headers.insert("X-Api-Key", key);
        let client = Client::builder()
            .no_proxy()
            .default_headers(headers)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            kind,
            base: url.as_str().trim_end_matches('/').to_owned(),
            client,
        })
    }

    fn get_optional<T: DeserializeOwned>(&self, resource: &str) -> Result<Option<T>> {
        let response = self
            .client
            .get(format!("{}/api/v3/{resource}", self.base))
            .send()
            .map_err(|e| e.without_url())
            .with_context(|| format!("{} API unavailable ({resource})", self.kind))?;
        let status = response.status();
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        ensure!(
            status.is_success(),
            "{} API returned HTTP {status} ({resource})",
            self.kind
        );
        Ok(Some(response.json().map_err(|_| {
            anyhow::anyhow!("{} API returned invalid JSON ({resource})", self.kind)
        })?))
    }

    fn get<T: DeserializeOwned>(&self, resource: &str) -> Result<T> {
        self.get_optional(resource)?
            .with_context(|| format!("{} resource not found ({resource})", self.kind))
    }

    pub fn owner(&self, id: i64) -> Result<Option<Owner>> {
        let owner: Option<Owner> =
            self.get_optional(&format!("{}/{id}", self.kind.owner_resource()))?;
        ensure!(
            owner.as_ref().is_none_or(|owner| owner.id == id),
            "{} returned a different owner ID",
            self.kind
        );
        Ok(owner)
    }

    pub fn select(&self, selector: &str) -> Result<Vec<Owner>> {
        let rows: Vec<Owner> = self.get(self.kind.owner_resource())?;
        let title = selector.to_lowercase();
        Ok(rows
            .into_iter()
            .filter(|owner| owner.id > 0 && owner.title.to_lowercase() == title)
            .collect())
    }

    pub fn file(&self, id: i64, scene: Option<&str>) -> Result<Option<Video>> {
        let Some(file): Option<RawFile> =
            self.get_optional(&format!("{}/{id}", self.kind.file_resource()))?
        else {
            return Ok(None);
        };
        ensure!(
            file.id == id && file.owner_id > 0,
            "{} returned invalid file association",
            self.kind
        );
        let owner = self
            .owner(file.owner_id)?
            .context("Arr file references missing owner")?;
        let episodes = if self.kind == Kind::Sonarr {
            self.get::<Vec<Episode>>(&format!("episode?episodeFileId={id}"))?
        } else {
            Vec::new()
        };
        Ok(Some(self.video(file, &owner, &episodes, scene)?))
    }

    pub fn library(&self, owner: &Owner) -> Result<Library> {
        let files: Vec<RawFile> = self.get(&match self.kind {
            Kind::Sonarr => format!("episodefile?seriesId={}", owner.id),
            Kind::Radarr => format!("moviefile?movieId={}", owner.id),
        })?;
        let mut by_file = BTreeMap::<i64, Vec<Episode>>::new();
        if self.kind == Kind::Sonarr {
            let episodes: Vec<Episode> = self.get(&format!("episode?seriesId={}", owner.id))?;
            for episode in episodes {
                ensure!(
                    episode.series_id == owner.id,
                    "Sonarr returned an episode from another series"
                );
                by_file
                    .entry(episode.episode_file_id)
                    .or_default()
                    .push(episode);
            }
        }
        let mut library = Library {
            files: Vec::with_capacity(files.len()),
            missing: Vec::new(),
        };
        for file in files {
            ensure!(
                file.owner_id == owner.id,
                "{} returned a file from another title",
                self.kind
            );
            let episodes = by_file.remove(&file.id).unwrap_or_default();
            let id = file.id;
            match self.video(file, owner, &episodes, None) {
                Ok(video) => library.files.push(video),
                Err(error) => library.missing.push(format!(
                    "{} file {id}: cannot use video; {error}",
                    self.kind
                )),
            }
        }
        let mut missing = by_file.into_values().flatten().collect::<Vec<_>>();
        missing.sort_by_key(Episode::coordinates);
        for episode in missing {
            let (s, e) = episode.coordinates();
            library
                .missing
                .push(format!("S{s:02}E{e:02}: no video; no imported file"));
        }
        Ok(library)
    }

    fn video(
        &self,
        file: RawFile,
        owner: &Owner,
        linked: &[Episode],
        scene: Option<&str>,
    ) -> Result<Video> {
        ensure!(file.id > 0, "{} returned an invalid file ID", self.kind);
        ensure!(
            self.kind != Kind::Sonarr || !linked.is_empty(),
            "Sonarr file no longer has associated episodes"
        );
        ensure!(
            linked
                .iter()
                .all(|episode| episode.series_id == owner.id && episode.episode_file_id == file.id),
            "Sonarr returned unrelated episodes for file {}",
            file.id
        );
        let mut episodes = linked.iter().map(Episode::coordinates).collect::<Vec<_>>();
        episodes.sort_unstable();
        episodes.dedup();
        Ok(Video {
            kind: self.kind,
            file_id: file.id,
            owner_id: owner.id,
            title: owner.title.clone(),
            year: owner.year.filter(|year| *year > 0),
            imdb_id: owner.imdb_id.clone().and_then(nonblank),
            tmdb_id: external_id(owner.tmdb_id),
            tvdb_id: external_id(owner.tvdb_id),
            episode_tvdb_id: if linked.len() == 1 {
                external_id(linked[0].tvdb_id)
            } else {
                None
            },
            episodes,
            path: file
                .path
                .and_then(nonblank)
                .context("Arr returned no file path")?
                .into(),
            release: scene
                .map(str::to_owned)
                .and_then(nonblank)
                .or_else(|| file.scene_name.and_then(nonblank)),
            release_group: file.release_group.and_then(nonblank),
            quality: file
                .quality
                .and_then(|q| q.quality)
                .map(|q| q.name)
                .and_then(nonblank),
            edition: file.edition.and_then(nonblank),
            original_language: owner
                .original_language
                .as_ref()
                .map(|v| v.name.clone())
                .and_then(nonblank),
        })
    }
}

fn nonblank(value: String) -> Option<String> {
    (!value.trim().is_empty()).then_some(value)
}

fn external_id(value: Option<i64>) -> Option<u64> {
    value.filter(|id| *id > 0).map(|id| id as u64)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Episode {
    series_id: i64,
    episode_file_id: i64,
    tvdb_id: Option<i64>,
    season_number: u32,
    episode_number: u32,
}

impl Episode {
    fn coordinates(&self) -> (u32, u32) {
        (self.season_number, self.episode_number)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFile {
    id: i64,
    #[serde(rename = "seriesId", alias = "movieId")]
    owner_id: i64,
    path: Option<String>,
    scene_name: Option<String>,
    release_group: Option<String>,
    quality: Option<Quality>,
    edition: Option<String>,
}

#[derive(Deserialize)]
struct Quality {
    quality: Option<Named>,
}

#[derive(Deserialize)]
struct Named {
    name: String,
}
