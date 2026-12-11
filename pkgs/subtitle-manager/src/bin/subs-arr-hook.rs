use std::collections::HashMap;

use anyhow::{Context, Result, bail, ensure};
use subtitle_manager::{
    arr::Kind,
    config,
    control::{self, Request},
};

fn main() -> Result<()> {
    let mut env = HashMap::new();
    for (key, value) in std::env::vars_os() {
        let Some(key) = key.to_str() else { continue };
        let key = key.to_ascii_lowercase();
        if key.starts_with("sonarr_") || key.starts_with("radarr_") {
            if let Some(previous) = env.insert(key.clone(), value.clone()) {
                ensure!(previous == value, "conflicting case variants of {key}");
            }
        }
    }
    let get = |key: &str| env.get(key).and_then(|s| s.to_str());
    let event = |key: &str| -> Result<Option<&str>> {
        env.get(key)
            .map(|value| value.to_str().context("invalid Arr event type"))
            .transpose()
    };
    let (kind, event, id, scene, source) =
        match (event("sonarr_eventtype")?, event("radarr_eventtype")?) {
            (Some(event), None) => (
                Kind::Sonarr,
                event,
                "sonarr_episodefile_id",
                "sonarr_episodefile_scenename",
                "sonarr_release_title",
            ),
            (None, Some(event)) => (
                Kind::Radarr,
                event,
                "radarr_moviefile_id",
                "radarr_moviefile_scenename",
                "radarr_release_title",
            ),
            _ => bail!("expected exactly one Sonarr or Radarr event"),
        };
    let request = if event.eq_ignore_ascii_case("test") {
        Request::Ping
    } else if event.eq_ignore_ascii_case("download") {
        let file_id: i64 = get(id)
            .and_then(|id| id.parse().ok())
            .filter(|id| *id > 0)
            .with_context(|| format!("Download requires a positive singular {id}"))?;
        let scene = [scene, source]
            .into_iter()
            .filter_map(get)
            .find(|s| !s.trim().is_empty())
            .map(str::to_owned);
        Request::Import {
            kind,
            file_id,
            scene,
        }
    } else {
        return Ok(());
    };
    for line in control::call(&config::socket(), &request)? {
        println!("{line}");
    }
    Ok(())
}
