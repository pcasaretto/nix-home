use std::{collections::BTreeMap, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use reqwest::{StatusCode, Url};
use serde::Deserialize;

use super::{
    Candidate, Download, OpenSubtitlesAccount, Provider, Providers, credential, json, matcher,
    read_limited,
};
use crate::{
    arr::{Kind, Video},
    media::{is_brazilian_tag, is_partial},
};

const PROVIDER: Provider = Provider::OpenSubtitles;
const PUBLIC_API: &str = "https://api.opensubtitles.com/api/v1";

#[derive(Deserialize)]
struct SearchResponse {
    data: Vec<Row>,
    total_pages: Option<u32>,
}

#[derive(Deserialize)]
struct Row {
    attributes: Attributes,
}

#[derive(Deserialize)]
struct Attributes {
    #[serde(default)]
    moviehash_match: bool,
    feature_details: Option<Feature>,
    files: Vec<File>,
    language: Option<String>,
    #[serde(default)]
    foreign_parts_only: bool,
    release: Option<String>,
    nb_cd: Option<u32>,
}

#[derive(Default, Deserialize)]
struct Feature {
    feature_type: Option<String>,
    title: Option<String>,
    parent_title: Option<String>,
    year: Option<u32>,
    imdb_id: Option<Imdb>,
    parent_imdb_id: Option<Imdb>,
    tmdb_id: Option<u64>,
    parent_tmdb_id: Option<u64>,
    season_number: Option<u32>,
    episode_number: Option<u32>,
    edition: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Imdb {
    Number(u64),
    Text(String),
}

impl Imdb {
    fn number(&self) -> Option<u64> {
        match self {
            Self::Number(id) => Some(*id).filter(|id| *id > 0),
            Self::Text(id) => imdb_id(id),
        }
    }
}

fn imdb_id(id: &str) -> Option<u64> {
    id.strip_prefix("tt")
        .unwrap_or(id)
        .parse()
        .ok()
        .filter(|id| *id > 0)
}

#[derive(Deserialize)]
struct File {
    file_id: u64,
    #[serde(default)]
    file_name: String,
}

#[derive(Deserialize)]
struct Login {
    token: String,
    base_url: Option<String>,
}

#[derive(Deserialize)]
struct Link {
    link: String,
    remaining: Option<u64>,
    reset_time: Option<String>,
}

pub(super) fn search(
    p: &mut Providers,
    account: &OpenSubtitlesAccount,
    video: &Video,
    hash: Option<&str>,
) -> Result<Vec<Candidate>> {
    let key = credential(&account.api_key, "OpenSubtitles API key")?;
    // OpenSubtitles canonicalizes unsorted or upper-case query parameters via HTTP 301.
    // Build canonical requests instead of forwarding credentials through redirects.
    let tv = video.kind == Kind::Sonarr;
    let mut query = BTreeMap::from([("languages", "pt-br".to_owned())]);
    if let Some(id) = video.imdb_id.as_deref().and_then(imdb_id) {
        query.insert(
            if tv { "parent_imdb_id" } else { "imdb_id" },
            id.to_string(),
        );
    } else if let Some(id) = video.tmdb_id {
        query.insert(
            if tv { "parent_tmdb_id" } else { "tmdb_id" },
            id.to_string(),
        );
    } else {
        query.insert("query", matcher::normalize_release(&video.title));
    }
    if let Some(&(season, episode)) = video.episodes.first() {
        query.insert("season_number", season.to_string());
        query.insert("episode_number", episode.to_string());
    }
    if let Some(hash) = hash {
        query.insert("moviehash", hash.to_owned());
    }
    let endpoint = format!("{}/subtitles", p.opensubtitles_url);
    let mut hits = Vec::new();
    for page in 1..=50 {
        if page > 1 {
            query.insert("page", page.to_string());
        }
        let mut request = p.http.get(&endpoint).header("Api-Key", key).query(&query);
        if let Some(token) = p.os_token.as_deref() {
            request = request.bearer_auth(token);
        }
        let response = request
            .send()
            .map_err(|e| e.without_url())
            .context("OpenSubtitles search request failed")?;
        invalidate_on_unauthorized(p, response.status());
        let parsed: SearchResponse = json(
            p.status(PROVIDER, response, "search")?,
            "OpenSubtitles search",
        )?;
        let last_page = parsed.total_pages.unwrap_or(page);
        for row in parsed.data {
            collect_candidates(video, hash.is_some(), row.attributes, &mut hits);
        }
        if page >= last_page {
            return Ok(hits);
        }
        if page < 50 {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    bail!("OpenSubtitles exceeded the search page limit")
}

fn collect_candidates(
    video: &Video,
    submitted_hash: bool,
    attributes: Attributes,
    hits: &mut Vec<Candidate>,
) {
    let feature = attributes.feature_details.unwrap_or_default();
    let tv = video.kind == Kind::Sonarr;
    let (imdb, tmdb, title) = if tv {
        (
            feature.parent_imdb_id.as_ref(),
            feature.parent_tmdb_id,
            feature.parent_title.as_deref(),
        )
    } else {
        (
            feature.imdb_id.as_ref(),
            feature.tmdb_id,
            feature.title.as_deref(),
        )
    };
    let imdb = video
        .imdb_id
        .as_deref()
        .and_then(imdb_id)
        .zip(imdb.and_then(Imdb::number));
    let tmdb = video.tmdb_id.zip(tmdb.filter(|id| *id > 0));
    let conflict = imdb.is_some_and(|(a, b)| a != b) || tmdb.is_some_and(|(a, b)| a != b);
    let same_id = imdb.is_some_and(|(a, b)| a == b) || tmdb.is_some_and(|(a, b)| a == b);
    let same_title = title.is_some_and(|title| {
        matcher::normalize_release(title) == matcher::normalize_release(&video.title)
    }) && (tv || video.year.zip(feature.year).is_some_and(|(a, b)| a == b));
    let wrong_type = feature.feature_type.as_deref().is_some_and(|kind| {
        if tv {
            kind.eq_ignore_ascii_case("movie")
        } else {
            kind.eq_ignore_ascii_case("episode") || kind.eq_ignore_ascii_case("tvshow")
        }
    });
    let wrong_episode = if tv {
        !video.episodes.iter().any(|&(s, e)| {
            feature.season_number.is_none_or(|n| s == n)
                && feature.episode_number.is_none_or(|n| e == n)
        })
    } else {
        false
    };
    let episode_id_match = feature
        .season_number
        .zip(feature.episode_number)
        .is_some_and(|ep| video.episodes.contains(&ep));
    let target_language = attributes.language.as_deref().is_some_and(is_brazilian_tag);
    let hash_match = submitted_hash && attributes.moviehash_match;
    let pack = attributes.files.len() > 1 || attributes.nb_cd.is_some_and(|n| n > 1);
    let explicit_members = if pack && tv {
        attributes
            .files
            .iter()
            .filter(|file| {
                matcher::episode_set(&file.file_name) == video.episodes
                    && !is_partial(&file.file_name)
                    && !matcher::is_multipart(&file.file_name)
            })
            .count()
    } else {
        0
    };
    for file in attributes.files {
        if file.file_id == 0 {
            continue;
        }
        let release = attributes
            .release
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&file.file_name);
        let episode_set = matcher::episode_set(release);
        let file_episodes = matcher::episode_set(&file.file_name);
        let exact_episode_set =
            tv && (episode_set == video.episodes || file_episodes == video.episodes);
        let complete = !tv
            || exact_episode_set
            || video.episodes.len() == 1 && (episode_id_match || hash_match);
        let evidence = if conflict || wrong_type {
            Err("conflicting work ID or type")
        } else if wrong_episode
            || !complete
            || tv && !file_episodes.is_empty() && file_episodes != video.episodes
        {
            Err("episode coordinates do not match the video file")
        } else if !target_language {
            Err("result is not explicitly Brazilian Portuguese")
        } else if attributes.foreign_parts_only
            || is_partial(&file.file_name)
            || is_partial(release)
        {
            Err("forced, partial, commentary, or non-dialogue release")
        } else if pack && (explicit_members != 1 || file_episodes != video.episodes) {
            Err("ambiguous season pack or multipart subtitle")
        } else if !hash_match && !same_id && !same_title {
            Err("work identity not positively established")
        } else {
            matcher::evaluate(video, release, feature.edition.as_deref())
        };
        hits.push(Candidate {
            id: file.file_id,
            download: Download::OpenSubtitles,
            hash_match,
            evidence,
        });
    }
}

fn invalidate_on_unauthorized(p: &mut Providers, status: StatusCode) {
    if status == StatusCode::UNAUTHORIZED
        && p.os_token.take().is_some()
        && p.opensubtitles_url.starts_with("https://")
    {
        p.opensubtitles_url = PUBLIC_API.into();
    }
}

pub(super) fn download(
    p: &mut Providers,
    account: &OpenSubtitlesAccount,
    file_id: u64,
) -> Result<Vec<u8>> {
    let key = credential(&account.api_key, "OpenSubtitles API key")?;
    if p.os_token.is_none() {
        let username = credential(&account.username, "OpenSubtitles username")?;
        let password = credential(&account.password, "OpenSubtitles password")?;
        let response = p
            .http
            .post(format!("{}/login", p.opensubtitles_url))
            .header("Api-Key", key)
            .json(&serde_json::json!({"username": username, "password": password}))
            .send()
            .map_err(|e| e.without_url())
            .context("OpenSubtitles login request failed")?;
        if response.status() == StatusCode::UNAUTHORIZED {
            p.cool(PROVIDER, 86_400, "login credentials rejected".into());
        }
        let login: Login = json(
            p.status(PROVIDER, response, "login")?,
            "OpenSubtitles login",
        )?;
        ensure!(
            !login.token.is_empty(),
            "OpenSubtitles login did not return a token"
        );
        if p.opensubtitles_url.starts_with("https://") {
            let host = login
                .base_url
                .as_deref()
                .context("OpenSubtitles login did not return an API host")?;
            ensure!(
                matches!(host, "api.opensubtitles.com" | "vip-api.opensubtitles.com"),
                "untrusted OpenSubtitles API host"
            );
            p.opensubtitles_url = format!("https://{host}/api/v1");
        }
        p.os_token = Some(login.token);
    }

    let response = p
        .http
        .post(format!("{}/download", p.opensubtitles_url))
        .header("Api-Key", key)
        .bearer_auth(
            p.os_token
                .as_deref()
                .context("OpenSubtitles token is missing")?,
        )
        .json(&serde_json::json!({"file_id": file_id, "sub_format": "srt"}))
        .send()
        .map_err(|e| e.without_url())
        .context("OpenSubtitles download request failed")?;
    invalidate_on_unauthorized(p, response.status());
    let link: Link = json(
        p.status(PROVIDER, response, "download")?,
        "OpenSubtitles download",
    )?;
    if link.remaining == Some(0) {
        let wait = quota_reset(link.reset_time.as_deref()).unwrap_or(86_400);
        p.cool(
            PROVIDER,
            wait,
            format!("download quota exhausted; retry in {wait} seconds"),
        );
    }
    let url = Url::parse(&link.link)
        .map_err(|_| anyhow::anyhow!("invalid OpenSubtitles download URL"))?;
    let api = Url::parse(&p.opensubtitles_url)?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && (api.scheme() == "http" && url.origin() == api.origin()
                || api.scheme() == "https"
                    && url.scheme() == "https"
                    && matches!(
                        url.host_str(),
                        Some(
                            "www.opensubtitles.com"
                                | "dl.opensubtitles.com"
                                | "api.opensubtitles.com"
                                | "vip-api.opensubtitles.com"
                        )
                    )),
        "untrusted OpenSubtitles download URL"
    );
    // Use a fresh request: the signed link needs neither Api-Key nor bearer token.
    let response = p
        .http
        .get(url)
        .send()
        .map_err(|e| e.without_url())
        .context("OpenSubtitles subtitle retrieval failed")?;
    read_limited(p.status(PROVIDER, response, "subtitle retrieval")?)
}

fn quota_reset(text: Option<&str>) -> Option<u64> {
    let mut previous = None;
    let mut seconds = None::<u64>;
    for word in text?.split_ascii_whitespace() {
        let word = word.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        let multiplier = match word {
            "hour" | "hours" => 3600,
            "minute" | "minutes" => 60,
            "second" | "seconds" => 1,
            _ => 0,
        };
        if let Some(n) = previous
            && multiplier > 0
        {
            seconds = Some(seconds.unwrap_or(0).saturating_add(n * multiplier));
        }
        previous = word.parse::<u64>().ok().filter(|n| *n <= 86_400);
    }
    seconds.map(|n| n.clamp(1, 86_400))
}
