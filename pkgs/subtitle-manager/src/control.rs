use std::{
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    path::Path,
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::arr::Kind;

const REQUEST_LIMIT: u64 = 16 * 1024;
const RESPONSE_LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
pub enum Request {
    Ping,
    Import {
        kind: Kind,
        file_id: i64,
        scene: Option<String>,
    },
    Explain {
        selector: String,
    },
    Search {
        selector: String,
        episode: Option<(u32, u32)>,
        translate: bool,
    },
}

#[derive(Serialize, Deserialize)]
enum Reply {
    Ok(Vec<String>),
    Error(String),
}

fn read<T: DeserializeOwned>(stream: &UnixStream, limit: u64) -> Result<T> {
    let mut bytes = Vec::new();
    BufReader::new(stream)
        .take(limit + 1)
        .read_until(b'\n', &mut bytes)?;
    ensure!(bytes.len() as u64 <= limit, "control message too large");
    ensure!(bytes.last() == Some(&b'\n'), "incomplete control message");
    serde_json::from_slice(&bytes).context("invalid control message")
}

fn send<T: Serialize>(mut stream: &UnixStream, message: &T) -> Result<()> {
    serde_json::to_writer(&mut stream, message)?;
    stream.write_all(b"\n")?;
    Ok(())
}

pub fn call(socket: &Path, request: &Request) -> Result<Vec<String>> {
    let stream = UnixStream::connect(socket)
        .with_context(|| format!("subtitle worker is unreachable at {}", socket.display()))?;
    stream.set_read_timeout(Some(Duration::from_secs(
        if matches!(request, Request::Ping) {
            5
        } else {
            300
        },
    )))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    send(&stream, request)?;
    match read(&stream, RESPONSE_LIMIT)? {
        Reply::Ok(lines) => Ok(lines),
        Reply::Error(reason) => bail!("{reason}"),
    }
}

pub(crate) fn serve(
    stream: UnixStream,
    handle: impl FnOnce(Request) -> Result<Vec<String>>,
) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let reply = match read(&stream, REQUEST_LIMIT).and_then(handle) {
        Ok(lines) => Reply::Ok(lines),
        Err(e) => Reply::Error(format!("{e:#}")),
    };
    send(&stream, &reply)
}
