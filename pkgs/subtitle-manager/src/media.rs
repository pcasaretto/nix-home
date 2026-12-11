use anyhow::{Context, Result, anyhow, bail, ensure};
use encoding_rs::WINDOWS_1252;
use serde::{Deserialize, Serialize};
use srtlib::Timestamp;
use std::borrow::Cow;
use std::fmt::Write as _;
use std::fs;
use std::io::Read;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
fn bounded_child_stdout(
    child: &mut std::process::Child,
    limit: u64,
    what: &str,
) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .context("child stdout is unavailable")?
        .take(limit + 1)
        .read_to_end(&mut bytes);
    if read.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    read?;
    if bytes.len() as u64 > limit {
        let _ = child.kill();
        let _ = child.wait();
        bail!("{what} exceeds the permitted output size");
    }
    if !child.wait()?.success() {
        bail!("{what} command failed");
    }
    Ok(bytes)
}

const MAX_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Identity {
    pub device: u64,
    pub inode: u64,
    pub size: u64,
    pub mtime_sec: i64,
    pub mtime_nsec: i64,
}

pub fn identity(path: &Path) -> Result<Identity> {
    let m = fs::metadata(path)
        .with_context(|| format!("reading media identity for {}", path.display()))?;
    if !m.is_file() {
        bail!("not a regular file: {}", path.display());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(Identity {
            device: m.dev(),
            inode: m.ino(),
            size: m.size(),
            mtime_sec: m.mtime(),
            mtime_nsec: m.mtime_nsec(),
        })
    }
    #[cfg(not(unix))]
    {
        Ok(Identity {
            device: 0,
            inode: 0,
            size: m.len(),
            mtime_sec: 0,
            mtime_nsec: 0,
        })
    }
}

pub fn resolve(root: &Path, path: &Path) -> Result<Option<PathBuf>> {
    let root = match root.canonicalize() {
        Ok(p) => p,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let candidate = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    let resolved = match candidate.canonicalize() {
        Ok(p) => p,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    if !resolved.starts_with(&root) {
        bail!("media path escapes permitted root");
    }
    let m = fs::metadata(&resolved)?;
    if !m.is_file() {
        bail!("media path is not a regular file");
    }
    Ok(Some(resolved))
}
pub fn final_path(video: &Path) -> Result<PathBuf> {
    let parent = video
        .parent()
        .ok_or_else(|| anyhow!("video has no parent directory"))?;
    let stem = video
        .file_stem()
        .ok_or_else(|| anyhow!("video has no file stem"))?;
    let mut name = stem.to_os_string();
    name.push(".pt-BR.srt");
    Ok(parent.join(name))
}

#[derive(Debug, Clone)]
pub enum Source {
    Sidecar {
        path: PathBuf,
        label: String,
        extension: String,
        language: String,
    },
    Embedded {
        index: u32,
        label: String,
        language: String,
    },
}
impl Source {
    pub fn label(&self) -> String {
        match self {
            Self::Sidecar { label, .. } | Self::Embedded { label, .. } => label.clone(),
        }
    }
    pub fn cues(&self, video: &Path) -> Result<Vec<Cue>> {
        match self {
            Self::Sidecar {
                path, extension, ..
            } => parse_sidecar(path, extension),
            Self::Embedded { index, .. } => {
                let mut child = Command::new("ffmpeg")
                    .args([
                        "-nostdin",
                        "-v",
                        "error",
                        "-protocol_whitelist",
                        "file,pipe",
                        "-i",
                    ])
                    .arg(video)
                    .args(["-map", &format!("0:{index}"), "-f", "srt", "pipe:1"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .context("starting ffmpeg")?;
                let bytes = bounded_child_stdout(&mut child, MAX_BYTES, "embedded subtitle")?;
                parse(&bytes, "srt")
            }
        }
    }
}
#[derive(Debug, Clone)]
pub struct Inspection {
    pub coverage: Option<String>,
    pub notes: Vec<String>,
    pub sources: Vec<Source>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

pub fn is_brazilian_tag(s: &str) -> bool {
    let x = s.to_lowercase().replace('_', "-");
    x.split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
        .any(|part| matches!(part, "pt-br" | "pob" | "por-br"))
        || x.contains("brazilian portuguese")
        || x.contains("portuguese (brazil)")
        || x.contains("portuguese (brazilian)")
        || x.contains("portuguese, brazilian")
        || x.contains("portuguese-brazil")
        || x.contains("português (brasil)")
        || x.contains("português do brasil")
        || x.contains("português brasileiro")
}
pub fn is_partial(s: &str) -> bool {
    let normalized = s
        .to_lowercase()
        .replace(|c: char| !c.is_alphanumeric(), " ");
    let words: Vec<_> = normalized.split_whitespace().collect();
    words.iter().any(|word| {
        matches!(
            *word,
            "forced" | "signs" | "songs" | "commentary" | "partial"
        )
    }) || words
        .windows(2)
        .any(|pair| matches!(pair, ["foreign", "parts" | "part"] | ["non", "dialogue"]))
}

fn recognized_language(suffix: &str) -> Option<String> {
    for part in suffix.split('.') {
        let tag = part.trim().to_lowercase().replace('_', "-");
        if is_brazilian_tag(&tag) {
            return Some("pt-br".into());
        }
        let primary = tag
            .split_once('-')
            .map_or(tag.as_str(), |(primary, _)| primary);
        let normalized = match tag.as_str() {
            "pt-pt" | "por-pt" | "portuguese (portugal)" | "european portuguese" => "pt-pt",
            "eng" | "english" => "en",
            "spa" | "spanish" => "es",
            "fra" | "fre" | "french" => "fr",
            "deu" | "ger" | "german" => "de",
            "ita" | "italian" => "it",
            "jpn" | "japanese" => "ja",
            "kor" | "korean" => "ko",
            "zho" | "chi" | "chinese" => "zh",
            "rus" | "russian" => "ru",
            "nld" | "dut" | "dutch" => "nl",
            "pol" | "polish" => "pl",
            "swe" | "swedish" => "sv",
            "dan" | "danish" => "da",
            "nor" | "norwegian" => "no",
            "fin" | "finnish" => "fi",
            "tur" | "turkish" => "tr",
            "ara" | "arabic" => "ar",
            "heb" | "hebrew" => "he",
            "hin" | "hindi" => "hi",
            "tha" | "thai" => "th",
            "ell" | "gre" | "greek" => "el",
            "ces" | "cze" | "czech" => "cs",
            "hun" | "hungarian" => "hu",
            "ron" | "rum" | "romanian" => "ro",
            "ukr" | "ukrainian" => "uk",
            "ind" | "indonesian" => "id",
            "vie" | "vietnamese" => "vi",
            _ if matches!(
                primary,
                "en" | "es"
                    | "fr"
                    | "de"
                    | "it"
                    | "ja"
                    | "ko"
                    | "zh"
                    | "ru"
                    | "nl"
                    | "pl"
                    | "sv"
                    | "da"
                    | "no"
                    | "fi"
                    | "tr"
                    | "ar"
                    | "he"
                    | "hi"
                    | "th"
                    | "el"
                    | "cs"
                    | "hu"
                    | "ro"
                    | "uk"
                    | "id"
                    | "vi"
            ) =>
            {
                primary
            }
            _ => continue,
        };
        return Some(normalized.to_owned());
    }
    None
}

pub fn inspect(
    video: &Path,
    original_language: Option<&str>,
    ignore_sidecar: Option<&Path>,
) -> Result<Inspection> {
    let mut notes = Vec::new();
    let mut sources = Vec::new();
    let mut coverage: Option<String> = None;
    let mut errors = Vec::new();
    let canonical = video.canonicalize().context("resolving video path")?;
    let stem = canonical
        .file_stem()
        .and_then(|stem| stem.to_str())
        .context("video has no UTF-8 stem")?;
    let parent = canonical
        .parent()
        .context("video has no parent directory")?;
    for ent in fs::read_dir(parent).context("listing video directory")? {
        let p = ent?.path();
        if p == canonical || ignore_sidecar.is_some_and(|ignored| ignored == p.as_path()) {
            continue;
        }
        let Some(ext) = p
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
        else {
            continue;
        };
        if !matches!(ext.as_str(), "srt" | "ass" | "ssa" | "vtt") {
            continue;
        }
        let Some(name_stem) = p.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(suffix) = name_stem
            .strip_prefix(stem)
            .and_then(|rest| rest.strip_prefix('.').or((rest.is_empty()).then_some("")))
        else {
            continue;
        };
        let Some(language) = recognized_language(suffix) else {
            notes.push(format!(
                "sidecar {} has no explicit eligible language",
                p.display()
            ));
            continue;
        };
        let target = language == "pt-br";
        let label = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        if is_partial(suffix) {
            continue;
        }
        let canonical_side = match p.canonicalize() {
            Ok(c) if c.parent() == Some(parent) && fs::metadata(&c).is_ok_and(|m| m.is_file()) => c,
            result => {
                let message = if result.is_ok() {
                    format!(
                        "sidecar {label} resolves outside the video directory or is not a regular file"
                    )
                } else {
                    format!("sidecar {label} cannot be resolved")
                };
                if target {
                    errors.push(message);
                } else {
                    notes.push(message);
                }
                continue;
            }
        };
        if target {
            match parse_sidecar(&canonical_side, &ext) {
                Ok(_) => {
                    coverage.get_or_insert(label);
                }
                Err(e) => errors.push(format!(
                    "sidecar conflict: {label} could not be verified: {e:#}"
                )),
            }
        } else {
            sources.push(Source::Sidecar {
                path: canonical_side,
                label,
                extension: ext,
                language,
            });
        }
    }
    let probe = Command::new("ffprobe").args(["-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "s", "-show_entries", "stream=index,codec_name:stream_tags=language,title:stream_disposition=forced,comment,commentary,hearing_impaired", "-of", "json"]).arg(&canonical).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let val = match probe {
        Ok(mut child) => match bounded_child_stdout(&mut child, 1024 * 1024, "ffprobe metadata") {
            Ok(bytes) => match serde_json::from_slice::<serde_json::Value>(&bytes) {
                Ok(v) => Some(v),
                Err(_) => {
                    errors.push("ffprobe returned unreadable subtitle metadata".into());
                    None
                }
            },
            Err(e) => {
                errors.push(format!("ffprobe failed to inspect subtitle streams: {e}"));
                None
            }
        },
        Err(e) => {
            errors.push(format!("ffprobe could not start: {e}"));
            None
        }
    };
    if let Some(val) = val {
        if let Some(streams) = val.get("streams").and_then(|v| v.as_array()) {
            for s in streams {
                let Some(idx) = s
                    .get("index")
                    .and_then(|x| x.as_u64())
                    .and_then(|x| u32::try_from(x).ok())
                else {
                    errors.push("subtitle stream has no usable index".into());
                    continue;
                };
                let tags = s.get("tags");
                let lang = tags
                    .and_then(|t| t.get("language"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let title = tags
                    .and_then(|t| t.get("title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let codec = s.get("codec_name").and_then(|v| v.as_str()).unwrap_or("");
                let disp = s.get("disposition");
                let forced = disp
                    .and_then(|d| d.get("forced"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0)
                    != 0;
                let commentary = ["comment", "commentary"].iter().any(|key| {
                    disp.and_then(|d| d.get(*key))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0)
                        != 0
                });
                let hearing = disp
                    .and_then(|d| d.get("hearing_impaired"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0)
                    != 0;
                let label = format!("embedded subtitle stream {idx} {lang} {title}")
                    .trim()
                    .to_string();
                let target = is_brazilian_tag(lang) || is_brazilian_tag(title);
                let language = if target {
                    Some("pt-br".to_string())
                } else {
                    recognized_language(lang).or_else(|| recognized_language(title))
                };
                if forced || commentary || is_partial(&label) {
                    continue;
                }
                let Some(language) = language else {
                    notes.push(format!("subtitle stream {idx} has ambiguous language metadata; it cannot establish coverage or be translated"));
                    continue;
                };
                let text_codec = matches!(
                    codec,
                    "subrip" | "ass" | "ssa" | "webvtt" | "mov_text" | "text" | "ttml"
                );
                let image_codec = matches!(codec, "dvd_subtitle" | "hdmv_pgs_subtitle" | "xsub");
                if target {
                    if text_codec || image_codec {
                        coverage.get_or_insert(label.clone());
                        if image_codec {
                            notes.push(format!("Brazilian Portuguese image subtitle stream {idx} provides playable coverage but cannot be used for translation"));
                        }
                    } else {
                        errors.push(format!(
                            "Brazilian Portuguese stream {idx} has unsupported codec {codec}"
                        ));
                    }
                } else if text_codec {
                    sources.push(Source::Embedded {
                        index: idx,
                        label: if hearing {
                            format!("{label} SDH")
                        } else {
                            label
                        },
                        language,
                    });
                } else if image_codec {
                    notes.push(format!(
                        "non-target image subtitle stream {idx} is present but cannot be translated"
                    ));
                } else {
                    notes.push(format!(
                        "non-target subtitle stream {idx} has unsupported codec {codec}"
                    ));
                }
            }
        } else {
            errors.push("ffprobe omitted subtitle stream metadata".into());
        }
    }
    ensure!(
        coverage.is_some() || errors.is_empty(),
        "cannot establish subtitle coverage: {}",
        errors.join("; ")
    );
    notes.extend(errors);
    let preferred = original_language
        .and_then(recognized_language)
        .unwrap_or_default();
    sources.sort_by_key(|s| {
        let label = s.label().to_ascii_lowercase();
        let language = match s {
            Source::Sidecar { language, .. } | Source::Embedded { language, .. } => language,
        };
        let language_rank = if language == "en" {
            0
        } else if !preferred.is_empty() && language == &preferred {
            1
        } else {
            2
        };
        let embedded_rank = if matches!(s, Source::Embedded { .. }) {
            0
        } else {
            1
        };
        let sdh_rank = usize::from(label.contains("sdh") || label.contains("hearing impaired"));
        let stable = match s {
            Source::Embedded { index, .. } => format!("{index:010}"),
            Source::Sidecar { path, .. } => path.to_string_lossy().into_owned(),
        };
        (language_rank, embedded_rank, sdh_rank, stable)
    });
    Ok(Inspection {
        coverage,
        notes,
        sources,
    })
}
fn parse_sidecar(path: &Path, extension: &str) -> Result<Vec<Cue>> {
    parse(&read_limited(path)?, extension)
}

fn read_limited(path: &Path) -> Result<Vec<u8>> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        bail!("not a regular subtitle file");
    }
    if meta.len() > MAX_BYTES {
        bail!("subtitle exceeds 16 MiB");
    }
    let f = fs::File::open(path)?;
    let mut b = Vec::with_capacity(meta.len() as usize);
    f.take(MAX_BYTES + 1).read_to_end(&mut b)?;
    if b.len() as u64 > MAX_BYTES {
        bail!("subtitle exceeds 16 MiB");
    }
    Ok(b)
}

pub fn parse(bytes: &[u8], extension: &str) -> Result<Vec<Cue>> {
    ensure!(bytes.len() as u64 <= MAX_BYTES, "subtitle exceeds 16 MiB");
    let text = decode(bytes)?;
    ensure!(!text.contains('\0'), "subtitle contains binary data");
    match extension
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "srt" => parse_srt(&text),
        "ass" | "ssa" => convert(&text, "ass"),
        "vtt" => convert(&text, "webvtt"),
        _ => bail!("unsupported subtitle format"),
    }
}

fn convert(text: &str, format: &str) -> Result<Vec<Cue>> {
    let mut input =
        tempfile::NamedTempFile::new().context("creating local subtitle conversion input")?;
    input.write_all(text.as_bytes())?;
    let mut child = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            format,
            "-i",
        ])
        .arg(input.path())
        .args(["-map", "0:s:0", "-f", "srt", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("starting ffmpeg subtitle conversion")?;
    let bytes = bounded_child_stdout(&mut child, MAX_BYTES, "subtitle conversion")?;
    parse_srt(std::str::from_utf8(&bytes).context("ffmpeg emitted non-UTF-8 subtitles")?)
}

fn decode(bytes: &[u8]) -> Result<Cow<'_, str>> {
    if let Some((encoding, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        let (text, invalid) = encoding.decode_without_bom_handling(&bytes[bom..]);
        ensure!(!invalid, "subtitle has an invalid BOM encoding");
        return Ok(text);
    }
    Ok(match std::str::from_utf8(bytes) {
        Ok(text) => Cow::Borrowed(text),
        Err(_) => WINDOWS_1252.decode_without_bom_handling(bytes).0,
    })
}

fn parse_srt(text: &str) -> Result<Vec<Cue>> {
    let mut lines = text.lines();
    let mut cues: Vec<Cue> = Vec::new();
    while let Some(index) = lines.by_ref().map(str::trim).find(|line| !line.is_empty()) {
        ensure!(
            index.bytes().all(|b| b.is_ascii_digit()),
            "expected numeric SRT cue index"
        );
        let timing = lines.next().context("missing SRT cue timing")?;
        let (start, end) = timing
            .split_once("-->")
            .context("missing SRT timing separator")?;
        let mut end = end.split_whitespace();
        let start_ms = parse_time(start.trim())?;
        let end_ms = parse_time(end.next().context("missing SRT end time")?)?;
        ensure!(end_ms > start_ms, "invalid cue duration");
        ensure!(
            cues.last().is_none_or(|c| c.start_ms <= start_ms),
            "subtitle cues are out of order"
        );
        let mut dialogue = String::new();
        for line in lines.by_ref().take_while(|line| !line.trim().is_empty()) {
            if !dialogue.is_empty() {
                dialogue.push('\n');
            }
            dialogue.push_str(line.trim_end());
        }
        ensure!(!dialogue.trim().is_empty(), "empty SRT cue");
        cues.push(Cue {
            start_ms,
            end_ms,
            text: dialogue,
        });
    }
    ensure!(!cues.is_empty(), "subtitle contains no timed nonblank cues");
    Ok(cues)
}

fn parse_time(time: &str) -> Result<u64> {
    let (h, rest) = time.split_once(':').context("invalid SRT timestamp")?;
    let (m, rest) = rest.split_once(':').context("invalid SRT timestamp")?;
    let (s, ms) = rest
        .split_once([',', '.'])
        .context("invalid SRT timestamp")?;
    ensure!(
        (2..=3).contains(&h.len())
            && m.len() == 2
            && s.len() == 2
            && ms.len() == 3
            && [h, m, s, ms]
                .iter()
                .all(|v| v.bytes().all(|b| b.is_ascii_digit())),
        "invalid SRT timestamp syntax"
    );
    // The library normalizes out-of-range minute/second fields; reject them first.
    ensure!(
        m.as_bytes() < b"60".as_slice() && s.as_bytes() < b"60".as_slice(),
        "invalid SRT timestamp components"
    );
    let (hours, minutes, seconds, millis) = Timestamp::parse(time)
        .context("invalid SRT timestamp")?
        .get();
    Ok(u64::from(Timestamp::convert_to_milliseconds(
        hours, minutes, seconds, millis,
    )))
}

pub fn render(cues: &[Cue]) -> Result<String> {
    ensure!(!cues.is_empty(), "cannot render empty subtitle");
    let mut out = String::new();
    let mut previous = 0;
    for (i, cue) in cues.iter().enumerate() {
        ensure!(
            cue.start_ms >= previous
                && cue.end_ms > cue.start_ms
                && cue.end_ms <= u64::from(Timestamp::MAX_TIMESTAMP_MILLIS),
            "invalid cue timing"
        );
        ensure!(
            !cue.text.contains(['\0', '\r'])
                && cue.text.split('\n').all(|line| !line.trim().is_empty()),
            "invalid cue dialogue"
        );
        let start = Timestamp::from_milliseconds(cue.start_ms as u32);
        let end = Timestamp::from_milliseconds(cue.end_ms as u32);
        writeln!(&mut out, "{}\n{start} --> {end}\n{}\n", i + 1, cue.text)?;
        previous = cue.start_ms;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_cp1252_and_roundtrips() {
        let bytes = b"1\r\n00:00:01,250 --> 00:00:02,500\r\nOl\xe1!\r\n";
        let cues = parse(bytes, "srt").unwrap();
        assert_eq!(cues[0].text, "Olá!");
        assert_eq!(
            parse(render(&cues).unwrap().as_bytes(), "srt").unwrap(),
            cues
        );
    }
    #[test]
    fn tags_are_explicit_and_partials_are_rejected() {
        assert!(is_brazilian_tag("pt_BR"));
        assert!(is_brazilian_tag("pob"));
        assert!(!is_brazilian_tag("por"));
        assert!(!is_brazilian_tag("pt"));
        assert!(is_partial("Portuguese forced"));
    }
    #[test]
    fn final_sidecar_name_is_canonical() {
        assert_eq!(
            final_path(Path::new("/x/Show.mkv")).unwrap(),
            Path::new("/x/Show.pt-BR.srt")
        );
    }
}
