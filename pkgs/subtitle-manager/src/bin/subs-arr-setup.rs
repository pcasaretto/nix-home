use std::{
    env,
    path::Path,
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail, ensure};
use reqwest::{Method, Url, blocking::Client, header};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use subtitle_manager::{
    arr::Kind,
    config,
    control::{self, Request},
};

const NAME: &str = "Subtitle Manager";
const USAGE: &str = "Usage: subs-arr-setup <sonarr|radarr> <absolute-hook-path>";

fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let kind: Kind = args.next().context(USAGE)?.parse()?;
    let hook = args.next().context(USAGE)?;
    ensure!(
        args.next().is_none() && Path::new(&hook).is_absolute(),
        "{USAGE}"
    );
    let base_var = match kind {
        Kind::Sonarr => "SUBS_SONARR_URL",
        Kind::Radarr => "SUBS_RADARR_URL",
    };
    let url = Url::parse(&env::var(base_var).with_context(|| format!("{base_var} is required"))?)
        .context("invalid Arr URL")?;
    ensure!(
        url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "Arr URL must be loopback HTTP without credentials or query"
    );
    let socket = config::socket();
    let key = config::credential(&format!("{kind}-api-key"))?;
    let mut key = header::HeaderValue::from_str(&key).context("invalid Arr API key")?;
    key.set_sensitive(true);
    let mut headers = header::HeaderMap::new();
    headers.insert("X-Api-Key", key);
    let api = Api {
        base: format!("{}/api/v3", url.as_str().trim_end_matches('/')),
        client: Client::builder()
            .no_proxy()
            .default_headers(headers)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
    };
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let worker = control::call(&socket, &Request::Ping);
        let arr = api.request::<Value>(Method::GET, "system/status", None);
        if worker.is_ok() && arr.is_ok() {
            break;
        }
        if Instant::now() >= deadline {
            bail!(
                "timed out waiting for worker and {kind}: worker={}, Arr={}",
                worker
                    .err()
                    .map_or_else(|| "ready".into(), |e| format!("{e:#}")),
                arr.err()
                    .map_or_else(|| "ready".into(), |e| format!("{e:#}"))
            );
        }
        thread::sleep(Duration::from_secs(1));
    }
    reconcile(&api, &hook)
}

struct Api {
    base: String,
    client: Client,
}

impl Api {
    fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T> {
        let mut request = self
            .client
            .request(method.clone(), format!("{}/{path}", self.base));
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request
            .send()
            .map_err(|e| e.without_url())
            .with_context(|| format!("Arr {method} {path} request failed"))?;
        let status = response.status();
        ensure!(
            status.is_success(),
            "Arr {method} {path} returned HTTP {status}"
        );
        response
            .json()
            .map_err(|_| anyhow::anyhow!("Arr {method} {path} returned invalid notification JSON"))
    }
}

fn value_of<'a>(notification: &'a Value, name: &str) -> Option<&'a str> {
    notification["fields"]
        .as_array()?
        .iter()
        .find(|f| f["name"] == name)?["value"]
        .as_str()
}

fn event(key: &str) -> bool {
    key.strip_prefix("on")
        .and_then(|s| s.chars().next())
        .is_some_and(|c| c.is_ascii_uppercase())
        || key == "includeHealthWarnings"
}

fn reconcile(api: &Api, hook: &str) -> Result<()> {
    let schema: Vec<Value> = api.request(Method::GET, "notification/schema", None)?;
    let mut desired = schema
        .into_iter()
        .find(|n| n["implementation"] == "CustomScript")
        .context("Arr CustomScript notification schema missing")?;
    let fields = desired["fields"]
        .as_array_mut()
        .context("invalid CustomScript schema fields")?;
    let mut has_path = false;
    for field in fields {
        match field["name"].as_str() {
            Some("path") => {
                field["value"] = json!(hook);
                has_path = true;
            }
            Some("arguments") => field["value"] = json!(""),
            _ => (),
        }
    }
    ensure!(has_path, "Arr CustomScript schema has no path field");
    let notifications: Vec<Value> = api.request(Method::GET, "notification", None)?;
    let mut existing = None;
    for notification in &notifications {
        if notification["name"] == NAME {
            ensure!(
                existing.is_none(),
                "conflicting duplicate Subtitle Manager notifications"
            );
            ensure!(
                notification["implementation"] == "CustomScript",
                "Subtitle Manager name conflicts with an unrelated notification"
            );
            existing = Some(notification);
        } else if notification["implementation"] == "CustomScript"
            && value_of(notification, "path") == Some(hook)
        {
            bail!("a differently named notification already runs the subtitle hook");
        }
    }
    let settings = desired
        .as_object_mut()
        .context("invalid CustomScript schema")?;
    settings.insert("name".into(), json!(NAME));
    settings.insert("tags".into(), json!([]));
    for (key, value) in settings.iter_mut() {
        if event(key) && value.is_boolean() {
            *value = json!(false);
        }
    }
    let id = if let Some(old) = existing {
        let id = old["id"]
            .as_i64()
            .filter(|id| *id > 0)
            .context("notification has invalid ID")?;
        let events = old.as_object().context("invalid existing notification")?;
        let exact = value_of(old, "path") == Some(hook)
            && value_of(old, "arguments").is_none_or(str::is_empty)
            && old["tags"].as_array().is_some_and(Vec::is_empty)
            && old["onDownload"] == true
            && old["onUpgrade"] == true
            && !events.iter().any(|(key, value)| {
                event(key) && !matches!(key.as_str(), "onDownload" | "onUpgrade") && value == true
            });
        if exact {
            println!("{NAME} notification {id} already configured");
            return Ok(());
        }
        for (key, value) in events {
            if event(key) && value.is_boolean() {
                settings.insert(key.clone(), json!(false));
            }
        }
        settings.insert("id".into(), json!(id));
        Some(id)
    } else {
        settings.remove("id");
        None
    };
    settings.insert("onDownload".into(), json!(true));
    settings.insert("onUpgrade".into(), json!(true));
    let (method, path) = match id {
        Some(id) => (Method::PUT, format!("notification/{id}")),
        None => (Method::POST, "notification".into()),
    };
    let result: Value = api.request(method, &path, Some(&desired))?;
    ensure!(
        result["id"]
            .as_i64()
            .is_some_and(|n| n > 0 && id.is_none_or(|id| id == n)),
        "Arr returned an invalid reconciled notification ID"
    );
    println!("Configured {NAME} download and upgrade notifications");
    Ok(())
}
