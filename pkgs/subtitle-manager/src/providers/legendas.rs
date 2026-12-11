use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use reqwest::{StatusCode, Url};
use serde::Deserialize;

use super::{
    Candidate, Download, LegendasAccount, Provider, Providers, credential, json, matcher,
    read_limited,
};
use crate::{
    arr::{Kind, Video},
    media::{is_brazilian_tag, is_partial},
};

const PROVIDER: Provider = Provider::Legendas;

#[derive(Deserialize)]
struct Login {
    access_token: String,
}

#[derive(Deserialize)]
struct Movies {
    movies: Vec<Row>,
    #[serde(default)]
    has_more: bool,
}

#[derive(Deserialize)]
struct Television {
    tv_shows: Vec<Row>,
    #[serde(default)]
    has_more: bool,
}

#[derive(Deserialize)]
struct Row {
    id: u64,
    path: String,
    tmdb_id: Option<u64>,
    imdb_id: Option<String>,
    name: Option<String>,
    release_name: Option<String>,
    season: Option<u32>,
    episode: Option<u32>,
    year: Option<u32>,
    edition: Option<String>,
    language: Option<String>,
}

pub(super) fn search(
    p: &mut Providers,
    account: &LegendasAccount,
    video: &Video,
) -> Result<Vec<Candidate>> {
    let email = credential(&account.email, "Legendas.net email")?;
    let password = credential(&account.password, "Legendas.net password")?;
    if p.leg_token
        .as_ref()
        .is_none_or(|(_, expires)| *expires <= Instant::now())
    {
        let response = p
            .http
            .post(format!("{}/login", p.legendasnet_url))
            .json(&serde_json::json!({"email": email, "password": password}))
            .send()
            .map_err(|e| e.without_url())
            .context("Legendas.net login request failed")?;
        let login: Login = json(p.status(PROVIDER, response, "login")?, "Legendas.net login")?;
        ensure!(
            !login.access_token.is_empty(),
            "Legendas.net login returned no token"
        );
        p.leg_token = Some((
            login.access_token,
            Instant::now() + Duration::from_secs(55 * 60),
        ));
    }
    let base = Url::parse(&p.legendasnet_url)?;
    let mut url = base.clone();
    let television = video.kind == Kind::Sonarr;
    url.set_path(if television {
        "/api/v1/search/tv"
    } else {
        "/api/v1/search/movie"
    });
    {
        let mut params = url.query_pairs_mut();
        if let Some(id) = video.tmdb_id {
            params.append_pair("tmdb_id", &id.to_string());
        } else if let Some(id) = &video.imdb_id {
            params.append_pair("imdb_id", id);
        } else {
            params.append_pair("name", &video.title);
        }
        if let Some(&(season, episode)) = video.episodes.first() {
            params
                .append_pair("tv_season", &season.to_string())
                .append_pair("tv_episode", &episode.to_string());
        }
        params.append_pair("per_page", "25");
    }
    let mut hits = Vec::new();
    for page in 1..=50 {
        let response = p
            .http
            .get(url.clone())
            .query(&[("page", page)])
            .bearer_auth(
                &p.leg_token
                    .as_ref()
                    .context("Legendas.net token is missing")?
                    .0,
            )
            .send()
            .map_err(|e| e.without_url())
            .context("Legendas.net search request failed")?;
        if response.status() == StatusCode::UNAUTHORIZED {
            p.leg_token = None;
        }
        let response = p.status(PROVIDER, response, "search")?;
        let (rows, has_more) = if television {
            let response: Television = json(response, "Legendas.net television search")?;
            (response.tv_shows, response.has_more)
        } else {
            let response: Movies = json(response, "Legendas.net movie search")?;
            (response.movies, response.has_more)
        };
        hits.extend(
            rows.into_iter()
                .filter_map(|row| candidate(&base, video, row)),
        );
        if !has_more {
            return Ok(hits);
        }
        if page < 50 {
            std::thread::sleep(Duration::from_secs(2));
        }
    }
    bail!("Legendas.net exceeded the search page limit")
}

fn candidate(base: &Url, video: &Video, row: Row) -> Option<Candidate> {
    let url = base.join(&row.path).ok()?;
    if row.id == 0
        || url.origin() != base.origin()
        || !url.path().starts_with("/api/v1/download/")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }

    let remote_tmdb = row.tmdb_id.filter(|id| *id > 0);
    let remote_imdb = row.imdb_id.as_deref().filter(|id| !id.is_empty());
    let imdb = video.imdb_id.as_deref().zip(remote_imdb);
    let tmdb = video.tmdb_id.zip(remote_tmdb);
    let identity_conflict = imdb.is_some_and(|(a, b)| a != b) || tmdb.is_some_and(|(a, b)| a != b);
    let authoritative = imdb.is_some_and(|(a, b)| a == b) || tmdb.is_some_and(|(a, b)| a == b);
    let television = video.kind == Kind::Sonarr;
    let release = row.release_name.as_deref().unwrap_or("");
    let release_fields = matcher::normalize_release(release);
    let year_match = video.year.is_some_and(|year| {
        row.year.map_or_else(
            || {
                release_fields
                    .split_whitespace()
                    .any(|part| part.parse::<u32>() == Ok(year))
            },
            |candidate| year == candidate,
        )
    });
    let title_match = row.name.as_deref().is_some_and(|name| {
        matcher::normalize_release(name) == matcher::normalize_release(&video.title)
    }) && (television || year_match);
    let coordinates = row.season.zip(row.episode);
    let episode_match = !television
        || coordinates.is_some_and(|ep| video.episodes.contains(&ep))
            && (video.episodes.len() == 1 || matcher::episode_set(release) == video.episodes);
    let evidence = if identity_conflict {
        Err("conflicting work ID")
    } else if !episode_match {
        Err("episode coordinates do not match the video file")
    } else if is_partial(release) {
        Err("forced, partial, commentary, or non-dialogue release")
    } else if row
        .language
        .as_deref()
        .is_some_and(|language| !is_brazilian_tag(language))
    {
        Err("result is not Brazilian Portuguese")
    } else if !authoritative && !title_match {
        Err("work identity not positively established")
    } else {
        matcher::evaluate(video, release, row.edition.as_deref())
    };
    Some(Candidate {
        id: row.id,
        download: Download::Legendas(url),
        hash_match: false,
        evidence,
    })
}

pub(super) fn download(p: &mut Providers, url: &Url) -> Result<Vec<u8>> {
    let response = p
        .http
        .get(url.clone())
        .bearer_auth(
            &p.leg_token
                .as_ref()
                .context("Legendas.net token is missing")?
                .0,
        )
        .send()
        .map_err(|e| e.without_url())
        .context("Legendas.net download request failed")?;
    if response.status() == StatusCode::UNAUTHORIZED {
        p.leg_token = None;
    }
    let bytes = read_limited(p.status(PROVIDER, response, "download")?)?;
    let body = bytes.trim_ascii_start();
    if body.starts_with(b"{") {
        #[derive(Deserialize)]
        struct Message {
            message: String,
        }
        if serde_json::from_slice::<Message>(body).is_ok_and(|payload| {
            let message = payload.message.to_ascii_lowercase();
            message.contains("daily download limit") || message.contains("quota")
        }) {
            p.cool(
                PROVIDER,
                86_400,
                "daily download quota exhausted; no reset time supplied".into(),
            );
            bail!("Legendas.net daily download quota exhausted");
        }
        bail!("Legendas.net download returned JSON instead of subtitle text");
    }
    Ok(bytes)
}
