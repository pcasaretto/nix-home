mod archive;
mod legendas;
mod matcher;
mod opensubtitles;

use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
    io::Read,
    path::Path,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail, ensure};
use reqwest::{
    StatusCode, Url,
    blocking::{Client, Response},
    header::RETRY_AFTER,
};
use serde::{Deserialize, de::DeserializeOwned};

use crate::{
    arr::Video,
    media::{self, Cue},
};
use matcher::{MAX_SUBTITLE_BYTES, MatchEvidence};

#[derive(Deserialize, Default)]
pub struct Accounts {
    pub opensubtitles: Option<OpenSubtitlesAccount>,
    pub legendasnet: Option<LegendasAccount>,
    pub openwebui: Option<WebUiAccount>,
}

#[derive(Deserialize)]
pub struct OpenSubtitlesAccount {
    api_key: Option<String>,
    username: Option<String>,
    password: Option<String>,
}

#[derive(Deserialize)]
pub struct LegendasAccount {
    email: Option<String>,
    password: Option<String>,
}

#[derive(Deserialize)]
pub struct WebUiAccount {
    pub token: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
enum Provider {
    OpenSubtitles,
    Legendas,
}

impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::OpenSubtitles => "OpenSubtitles",
            Self::Legendas => "Legendas.net",
        }
    }
}

enum Download {
    OpenSubtitles,
    Legendas(Url),
}

struct Candidate {
    id: u64,
    download: Download,
    hash_match: bool,
    evidence: std::result::Result<MatchEvidence, &'static str>,
}

impl Candidate {
    fn provider(&self) -> Provider {
        match self.download {
            Download::OpenSubtitles => Provider::OpenSubtitles,
            Download::Legendas(_) => Provider::Legendas,
        }
    }

    fn label(&self) -> String {
        format!("{} file {}", self.provider().name(), self.id)
    }

    fn rank(&self) -> (Reverse<u8>, Provider, u64) {
        (
            Reverse(self.evidence.map_or(0, MatchEvidence::score)),
            self.provider(),
            self.id,
        )
    }
}

struct Cooldown {
    until: Instant,
    reason: String,
}

pub struct Providers {
    http: Client,
    opensubtitles_url: String,
    legendasnet_url: String,
    os_token: Option<String>,
    leg_token: Option<(String, Instant)>,
    cooldowns: HashMap<Provider, Cooldown>,
}

impl Providers {
    pub fn new() -> Result<Self> {
        let http = Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("subtitle-manager v0.1 (https://github.com/pcasaretto/nix-home)")
            .build()?;
        let opensubtitles_url = endpoint(
            "SUBS_OPENSUBTITLES_URL",
            "https://api.opensubtitles.com/api/v1",
        )?;
        let legendasnet_url = endpoint("SUBS_LEGENDASNET_URL", "https://legendas.net/api/v1")?;
        Ok(Self {
            http,
            opensubtitles_url,
            legendasnet_url,
            os_token: None,
            leg_token: None,
            cooldowns: HashMap::new(),
        })
    }

    fn blocked(&self, provider: Provider) -> Option<&str> {
        self.cooldowns
            .get(&provider)
            .filter(|c| c.until > Instant::now())
            .map(|c| c.reason.as_str())
    }

    fn cool(&mut self, provider: Provider, wait: u64, reason: String) {
        let until = Instant::now() + Duration::from_secs(wait.clamp(1, 86_400));
        if self
            .cooldowns
            .get(&provider)
            .is_none_or(|previous| previous.until < until)
        {
            self.cooldowns.insert(provider, Cooldown { until, reason });
        }
    }

    fn status(&mut self, provider: Provider, response: Response, action: &str) -> Result<Response> {
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            let wait = [RETRY_AFTER.as_str(), "ratelimit-reset"]
                .into_iter()
                .filter_map(|header| response.headers().get(header)?.to_str().ok()?.parse().ok())
                .next()
                .unwrap_or(60);
            self.cool(
                provider,
                wait,
                format!("rate limit; retry in {wait} seconds"),
            );
        }
        ensure!(
            status.is_success(),
            "{} {action} returned HTTP {status}",
            provider.name()
        );
        Ok(response)
    }

    pub fn find(
        &mut self,
        accounts: &Accounts,
        video: &Video,
        path: &Path,
        threshold: u8,
        mut note: impl FnMut(String) -> Result<()>,
        mut install: impl FnMut(Vec<Cue>, String) -> Result<bool>,
    ) -> Result<bool> {
        let mut seen = HashSet::new();
        let mut opensubtitles = Vec::new();
        let mut rejected = 0;

        let mut hash = None;
        if let Some(reason) = self.blocked(Provider::OpenSubtitles) {
            note(format!("OpenSubtitles blocked: {reason}"))?;
        } else if let Some(account) = &accounts.opensubtitles {
            match matcher::opensubtitles_hash(path) {
                Ok(computed) => hash = computed,
                Err(e) => note(format!("OpenSubtitles file hash unavailable: {e}"))?,
            }
            match opensubtitles::search(self, account, video, hash.as_deref()) {
                Ok(rows) if rows.is_empty() => note("OpenSubtitles: no results".into())?,
                Ok(rows) => opensubtitles = eligible(rows, &mut rejected, &mut note)?,
                Err(e) => note(format!("OpenSubtitles search failed: {e}"))?,
            }
        } else {
            note("OpenSubtitles credentials not configured".into())?;
        }
        let (mut hashes, mut ranked): (Vec<_>, Vec<_>) =
            opensubtitles.into_iter().partition(|row| row.hash_match);

        hashes.sort_unstable_by_key(Candidate::rank);
        for candidate in hashes {
            let why = format!(
                "confirmed hash {}",
                hash.as_deref()
                    .context("hash match without a submitted hash")?
            );
            if seen.insert((candidate.provider(), candidate.id))
                && self.try_candidate(accounts, video, &candidate, &why, &mut note, &mut install)?
            {
                return Ok(true);
            }
        }

        if let Some(reason) = self.blocked(Provider::Legendas) {
            note(format!("Legendas.net blocked: {reason}"))?;
        } else if let Some(account) = &accounts.legendasnet {
            match legendas::search(self, account, video) {
                Ok(rows) if rows.is_empty() => note("Legendas.net: no results".into())?,
                Ok(rows) => ranked.extend(eligible(rows, &mut rejected, &mut note)?),
                Err(e) => note(format!("Legendas.net search failed: {e}"))?,
            }
        } else {
            note("Legendas.net credentials not configured".into())?;
        }
        if rejected > 12 {
            note(format!(
                "{} other results failed matching gates",
                rejected - 12
            ))?;
        }

        ranked.sort_unstable_by_key(Candidate::rank);
        let mut ranked = ranked.into_iter();
        while let Some(candidate) = ranked.next() {
            if !seen.insert((candidate.provider(), candidate.id)) {
                continue;
            }
            let evidence = candidate.evidence.expect("rejected candidates never rank");
            let score = evidence.score();
            let why = format!("score {score} / threshold {threshold}: {evidence}");
            if score < threshold {
                note(format!("{} rejected: {why}", candidate.label()))?;
                break;
            }
            if self.try_candidate(accounts, video, &candidate, &why, &mut note, &mut install)? {
                if let Some(next) = ranked.find(|c| !seen.contains(&(c.provider(), c.id))) {
                    let score = next
                        .evidence
                        .expect("rejected candidates never rank")
                        .score();
                    note(format!(
                        "runner-up {}: score {score} / threshold {threshold}; {}",
                        next.label(),
                        if score < threshold {
                            "below threshold"
                        } else {
                            "lower rank, not downloaded"
                        }
                    ))?;
                }
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn try_candidate(
        &mut self,
        accounts: &Accounts,
        video: &Video,
        candidate: &Candidate,
        why: &str,
        note: &mut impl FnMut(String) -> Result<()>,
        install: &mut impl FnMut(Vec<Cue>, String) -> Result<bool>,
    ) -> Result<bool> {
        let label = candidate.label();
        if let Some(reason) = self.blocked(candidate.provider()) {
            note(format!("{label} not downloaded: {reason}"))?;
            return Ok(false);
        }
        note(format!("{label} accepted: {why}"))?;
        let payload = match &candidate.download {
            Download::OpenSubtitles => opensubtitles::download(
                self,
                accounts
                    .opensubtitles
                    .as_ref()
                    .context("OpenSubtitles credentials not configured")?,
                candidate.id,
            ),
            Download::Legendas(url) => legendas::download(self, url),
        };
        let payload = match payload {
            Ok(bytes) => bytes,
            Err(e) => {
                note(format!("{label} download failed: {e}"))?;
                return Ok(false);
            }
        };
        let parsed = if is_archive(&payload) {
            archive::subtitle_member(&payload, &video.episodes).and_then(|(name, bytes)| {
                let extension = name.rsplit_once('.').map_or("srt", |(_, ext)| ext);
                media::parse(&bytes, extension)
            })
        } else {
            let body = payload
                .strip_prefix(b"\xef\xbb\xbf")
                .unwrap_or(&payload)
                .trim_ascii_start();
            let extension = if body.starts_with(b"WEBVTT") {
                "vtt"
            } else if body.starts_with(b"[Script Info]") {
                "ass"
            } else {
                "srt"
            };
            media::parse(&payload, extension)
        };
        match parsed {
            Ok(cues) => install(cues, format!("{label} ({why})")),
            Err(e) => {
                note(format!("{label} payload rejected: {e:#}"))?;
                Ok(false)
            }
        }
    }
}

fn eligible(
    rows: Vec<Candidate>,
    rejected: &mut usize,
    note: &mut impl FnMut(String) -> Result<()>,
) -> Result<Vec<Candidate>> {
    let mut eligible = Vec::with_capacity(rows.len());
    for candidate in rows {
        if let Err(reason) = candidate.evidence {
            if *rejected < 12 {
                note(format!("{} rejected: {reason}", candidate.label()))?;
            }
            *rejected += 1;
        } else {
            eligible.push(candidate);
        }
    }
    Ok(eligible)
}

fn credential<'a>(field: &'a Option<String>, name: &'static str) -> Result<&'a str> {
    field
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .with_context(|| format!("{name} is not configured"))
}

fn endpoint(var: &str, default: &str) -> Result<String> {
    match std::env::var(var) {
        Ok(value) => loopback_endpoint(&value).with_context(|| format!("invalid {var}")),
        Err(std::env::VarError::NotPresent) => Ok(default.to_owned()),
        Err(_) => bail!("invalid {var}"),
    }
}

fn loopback_endpoint(value: &str) -> Result<String> {
    let mut url = Url::parse(value)?;
    ensure!(
        url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")),
        "test endpoint must be loopback HTTP"
    );
    ensure!(
        url.path() == "/"
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "test endpoint must be a base origin without credentials"
    );
    url.set_path("/api/v1");
    Ok(url.into())
}

fn read_limited(response: Response) -> Result<Vec<u8>> {
    ensure!(
        response
            .content_length()
            .is_none_or(|n| n <= MAX_SUBTITLE_BYTES as u64),
        "provider response exceeds 16 MiB limit"
    );
    let mut bytes = Vec::new();
    response
        .take((MAX_SUBTITLE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| anyhow::anyhow!("could not read provider response"))?;
    ensure!(
        bytes.len() <= MAX_SUBTITLE_BYTES,
        "provider response exceeds 16 MiB limit"
    );
    Ok(bytes)
}

fn json<T: DeserializeOwned>(response: Response, name: &str) -> Result<T> {
    serde_json::from_slice(&read_limited(response)?)
        .map_err(|_| anyhow::anyhow!("invalid {name} response"))
}

fn is_archive(bytes: &[u8]) -> bool {
    [
        b"PK\x03\x04".as_slice(),
        b"Rar!\x1a\x07",
        b"7z\xbc\xaf\x27\x1c",
    ]
    .into_iter()
    .any(|signature| bytes.starts_with(signature))
}
