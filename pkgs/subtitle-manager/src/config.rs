use std::{env, fs, path::PathBuf};

use anyhow::{Context, Result, ensure};

use crate::{
    arr::{Arr, Kind},
    providers::Accounts,
};

pub fn socket() -> PathBuf {
    path("SUBS_SOCKET", "/run/subtitle-manager/control.sock")
}

fn path(key: &str, default: &str) -> PathBuf {
    env::var_os(key).map_or_else(|| default.into(), PathBuf::from)
}

pub fn credential(name: &str) -> Result<String> {
    let directory =
        env::var_os("CREDENTIALS_DIRECTORY").context("CREDENTIALS_DIRECTORY is not set")?;
    let value = fs::read_to_string(PathBuf::from(directory).join(name))
        .with_context(|| format!("cannot read {name} credential"))?;
    let value = value.trim();
    ensure!(!value.is_empty(), "{name} credential is empty");
    Ok(value.to_owned())
}

pub fn arr(kind: Kind) -> Result<Arr> {
    let (var, default) = match kind {
        Kind::Sonarr => ("SUBS_SONARR_URL", "http://127.0.0.1:8989"),
        Kind::Radarr => ("SUBS_RADARR_URL", "http://127.0.0.1:7878"),
    };
    let base = env::var(var).unwrap_or_else(|_| default.into());
    Arr::new(kind, &base, credential(&format!("{kind}-api-key"))?)
}

pub(crate) struct Config {
    pub db: PathBuf,
    tv_root: PathBuf,
    movie_root: PathBuf,
    sonarr: Result<Arr>,
    radarr: Result<Arr>,
    pub accounts: Accounts,
    pub accounts_error: Option<String>,
    pub webui: String,
    pub model: String,
    pub threshold: u8,
}

impl Config {
    pub fn load() -> Result<Self> {
        let accounts = credential("accounts").and_then(|value| {
            serde_json::from_str(&value)
                .map_err(|_| anyhow::anyhow!("accounts credential is not valid account JSON"))
        });
        let (accounts, accounts_error) = match accounts {
            Ok(accounts) => (accounts, None),
            Err(e) => (
                Accounts::default(),
                Some(format!("account configuration: {e:#}")),
            ),
        };
        let threshold = env::var("SUBS_THRESHOLD")
            .unwrap_or_else(|_| "85".into())
            .parse()
            .context("SUBS_THRESHOLD must be an integer in 0..=100")?;
        ensure!(threshold <= 100, "SUBS_THRESHOLD must be in 0..=100");
        Ok(Self {
            db: path("SUBS_DB", "/var/lib/subtitle-manager/jobs.sqlite3"),
            tv_root: path("SUBS_TV_ROOT", "/mnt/external/media/tv"),
            movie_root: path("SUBS_MOVIE_ROOT", "/mnt/external/media/movies"),
            sonarr: arr(Kind::Sonarr),
            radarr: arr(Kind::Radarr),
            accounts,
            accounts_error,
            webui: env::var("SUBS_OPENWEBUI_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:8080".into()),
            model: env::var("SUBS_MODEL")
                .unwrap_or_else(|_| "accounts/fireworks/models/deepseek-v4p1-flash-1017".into()),
            threshold,
        })
    }

    pub fn arr(&self, kind: Kind) -> Result<&Arr> {
        let arr = match kind {
            Kind::Sonarr => &self.sonarr,
            Kind::Radarr => &self.radarr,
        };
        arr.as_ref()
            .map_err(|e| anyhow::anyhow!("{kind} configuration: {e:#}"))
    }

    pub fn root(&self, kind: Kind) -> &std::path::Path {
        match kind {
            Kind::Sonarr => &self.tv_root,
            Kind::Radarr => &self.movie_root,
        }
    }
}
