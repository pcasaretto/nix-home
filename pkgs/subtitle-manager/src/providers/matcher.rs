use std::{
    fmt,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::LazyLock,
};

use anyhow::{Context, Result};
use regex::Regex;

use crate::arr::Video;

pub const MAX_SUBTITLE_BYTES: usize = 16 * 1024 * 1024;

pub fn opensubtitles_hash(path: &Path) -> Result<Option<String>> {
    const WINDOW: usize = 65_536;
    let mut file = File::open(path).context("opening video for OpenSubtitles hash")?;
    let size = file.metadata()?.len();
    if size < (2 * WINDOW) as u64 {
        return Ok(None);
    }
    let mut sum = size;
    let mut buf = [0; WINDOW];
    for offset in [0, size - WINDOW as u64] {
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut buf)?;
        for word in buf.chunks_exact(8) {
            sum = sum.wrapping_add(u64::from_le_bytes(word.try_into().unwrap()));
        }
    }
    Ok(Some(format!("{sum:016x}")))
}

pub fn normalize_release(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut separator = false;
    for c in s.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            if separator && !out.is_empty() {
                out.push(' ');
            }
            out.push(c);
            separator = false;
        } else {
            separator = true;
        }
    }
    out
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct MatchEvidence {
    exact_release: bool,
    group: bool,
    source: bool,
    resolution: bool,
    codec: bool,
}

impl MatchEvidence {
    pub(super) fn score(self) -> u8 {
        if self.exact_release {
            return 100;
        }
        40 + u8::from(self.group) * 25
            + u8::from(self.source) * 20
            + u8::from(self.resolution) * 10
            + u8::from(self.codec) * 5
    }
}

impl fmt::Display for MatchEvidence {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.exact_release {
            return f.write_str("100 exact release");
        }
        f.write_str("40 identity")?;
        for (matched, component) in [
            (self.group, "25 group"),
            (self.source, "20 source"),
            (self.resolution, "10 resolution"),
            (self.codec, "5 codec"),
        ] {
            if matched {
                write!(f, " + {component}")?;
            }
        }
        Ok(())
    }
}

pub(super) fn release_of(video: &Video) -> &str {
    video
        .release
        .as_deref()
        .or_else(|| video.path.file_stem().and_then(|stem| stem.to_str()))
        .unwrap_or(&video.title)
}

pub(super) fn evaluate(
    video: &Video,
    candidate: &str,
    edition: Option<&str>,
) -> std::result::Result<MatchEvidence, &'static str> {
    let target = release_of(video);
    let a = normalize_release(strip_extension(target));
    let b = normalize_release(strip_extension(candidate));
    let quality = video.quality.as_deref().map(normalize_release);
    let from_quality = quality.as_deref().unwrap_or("");
    let a_source = source_family(&a).or_else(|| source_family(from_quality));
    let b_source = source_family(&b);
    if a_source.zip(b_source).is_some_and(|(a, b)| a != b) {
        return Err("conflicting source medium");
    }
    let explicit_target = video.edition.as_deref().map(normalize_release);
    let explicit_candidate = edition.map(normalize_release);
    let a_edition = explicit_target
        .as_deref()
        .and_then(cut)
        .or_else(|| cut(&a))
        .or(explicit_target.as_deref().filter(|s| !s.is_empty()));
    let b_edition = explicit_candidate
        .as_deref()
        .and_then(cut)
        .or_else(|| cut(&b))
        .or(explicit_candidate.as_deref().filter(|s| !s.is_empty()));
    if a_edition.zip(b_edition).is_some_and(|(a, b)| a != b) {
        return Err("conflicting edition");
    }
    if !video.episodes.is_empty() {
        let coordinates = episode_set(candidate);
        if !coordinates.is_empty() && coordinates != video.episodes {
            return Err("release name has conflicting episode set");
        }
    }
    if is_multipart(candidate) {
        return Err("season pack or multipart subtitle");
    }
    Ok(evidence(
        target,
        candidate,
        video.release_group.as_deref(),
        &a,
        &b,
        from_quality,
    ))
}

fn evidence(
    target: &str,
    candidate: &str,
    supplied_group: Option<&str>,
    a: &str,
    b: &str,
    quality: &str,
) -> MatchEvidence {
    let target_group = supplied_group
        .map(normalize_release)
        .filter(|s| !s.is_empty())
        .or_else(|| release_group(target));
    let group = target_group
        .zip(release_group(candidate))
        .is_some_and(|(a, b)| a == b);
    let source = source_family(a)
        .or_else(|| source_family(quality))
        .zip(source_family(b))
        .is_some_and(|(a, b)| a == b);
    let resolution = resolution(a)
        .or_else(|| resolution(quality))
        .zip(resolution(b))
        .is_some_and(|(a, b)| a == b);
    let codec = codec(a).zip(codec(b)).is_some_and(|(a, b)| a == b);
    let exact_release = !a.is_empty() && a == b && (group || source && resolution);
    MatchEvidence {
        exact_release,
        group,
        source,
        resolution,
        codec,
    }
}

fn strip_extension(name: &str) -> &str {
    if let Some((stem, suffix)) = name.rsplit_once('.')
        && [
            "srt", "ass", "ssa", "vtt", "mkv", "mp4", "avi", "mov", "m4v",
        ]
        .iter()
        .any(|ext| suffix.eq_ignore_ascii_case(ext))
    {
        return stem;
    }
    name
}

fn release_group(name: &str) -> Option<String> {
    let name = strip_extension(name);
    let (before, group) = name.rsplit_once('-')?;
    let token = group.split('.').next()?.trim();
    if token.len() < 2
        || !token.bytes().all(|b| b.is_ascii_alphanumeric())
        || !token.bytes().any(|b| b.is_ascii_alphabetic())
        || matches!(
            token.to_ascii_lowercase().as_str(),
            "dl" | "rip" | "br" | "pt" | "eng" | "en" | "sdh" | "ray"
        )
        || !before.contains(|c: char| c == '.' || c.is_whitespace())
    {
        None
    } else {
        Some(token.to_ascii_lowercase())
    }
}

fn source_family(s: &str) -> Option<&'static str> {
    [
        ("web dl", "WEB-DL"),
        ("webdl", "WEB-DL"),
        ("web rip", "WEBRip"),
        ("webrip", "WEBRip"),
        ("blu ray", "BluRay"),
        ("bluray", "BluRay"),
        ("bdrip", "BluRay"),
        ("brrip", "BluRay"),
        ("hdtv", "HDTV"),
        ("dvd", "DVD"),
        ("dvdrip", "DVD"),
        ("dvd rip", "DVD"),
    ]
    .into_iter()
    .find_map(|(tag, family)| has_words(s, tag).then_some(family))
}

fn has_words(s: &str, value: &str) -> bool {
    s.match_indices(value).any(|(start, _)| {
        let end = start + value.len();
        (start == 0 || s.as_bytes()[start - 1] == b' ')
            && (end == s.len() || s.as_bytes()[end] == b' ')
    })
}

fn resolution(s: &str) -> Option<&'static str> {
    ["4320p", "2160p", "1080p", "1080i", "720p", "576p", "480p"]
        .into_iter()
        .find(|v| has_words(s, v))
}

fn codec(s: &str) -> Option<&'static str> {
    [
        ("x265", "HEVC"),
        ("hevc", "HEVC"),
        ("h265", "HEVC"),
        ("h 265", "HEVC"),
        ("x264", "AVC"),
        ("avc", "AVC"),
        ("h264", "AVC"),
        ("h 264", "AVC"),
        ("av1", "AV1"),
        ("vp9", "VP9"),
        ("xvid", "MPEG4"),
        ("divx", "MPEG4"),
    ]
    .into_iter()
    .find_map(|(tag, family)| has_words(s, tag).then_some(family))
}

fn cut(s: &str) -> Option<&'static str> {
    [
        ("directors cut", "director"),
        ("director s cut", "director"),
        ("director cut", "director"),
        ("theatrical", "theatrical"),
        ("extended", "extended"),
        ("unrated", "unrated"),
        ("final cut", "final"),
        ("uncut", "uncut"),
        ("special edition", "special"),
        ("imax", "imax"),
    ]
    .into_iter()
    .find_map(|(tag, class)| has_words(s, tag).then_some(class))
}

pub(super) fn episode_set(release: &str) -> Vec<(u32, u32)> {
    static COORDS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:^|[^[:alnum:]])s([0-9]{1,3})e([0-9]{1,3})((?:[.-]?e[0-9]{1,3})*)")
            .unwrap()
    });
    let mut set = Vec::new();
    for capture in COORDS.captures_iter(release) {
        let season = capture[1].parse().unwrap();
        let episode = capture[2].parse().unwrap();
        set.push((season, episode));
        for next in capture[3]
            .split(['e', 'E'])
            .filter_map(|s| s.trim_end_matches(['-', '.']).parse().ok())
        {
            set.push((season, next));
        }
    }
    set.sort_unstable();
    set.dedup();
    set
}

pub(super) fn is_multipart(name: &str) -> bool {
    let norm = normalize_release(strip_extension(name));
    norm.split_whitespace().any(|token| {
        ["cd", "disc", "disk"].into_iter().any(|prefix| {
            token
                .strip_prefix(prefix)
                .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        })
    }) || has_words(&norm, "season pack")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn scores_release_specific_evidence_and_never_a_title_alone_as_exact() {
        let score = |target, candidate, group| {
            evidence(
                target,
                candidate,
                group,
                &normalize_release(strip_extension(target)),
                &normalize_release(strip_extension(candidate)),
                "",
            )
            .score()
        };
        assert_eq!(
            score("Show.S01E01.WEB-DL", "Show.S01E01.WEB-DL-GRP", Some("GRP")),
            85
        );
        assert_eq!(
            score(
                "Show.S01E01.1080p.WEB-DL.h264-GRP",
                "show.s01e01.1080p.x264-grp.srt",
                None
            ),
            80
        );
        assert_eq!(
            score("Show.S01E01.1080p.WEB-DL", "show s01e01 1080p web dl", None),
            100
        );
        assert_eq!(score("Show.S01E01", "show s01e01", None), 40);
    }

    #[test]
    fn hash_arithmetic_uses_size_and_both_little_endian_windows_with_wraparound() -> Result<()> {
        let mut file = tempfile::NamedTempFile::new()?;
        file.write_all(b"tiny")?;
        assert_eq!(opensubtitles_hash(file.path())?, None);
        file.as_file().set_len(131_072)?;
        file.seek(SeekFrom::Start(0))?;
        file.write_all(&u64::MAX.to_le_bytes())?;
        file.seek(SeekFrom::Start(131_064))?;
        file.write_all(&0x0102030405060708u64.to_le_bytes())?;
        assert_eq!(
            opensubtitles_hash(file.path())?.as_deref(),
            Some("0102030405080707")
        );
        Ok(())
    }

    #[test]
    fn distinguishes_a_multi_episode_release() {
        assert_eq!(
            episode_set("Show.S01E01E02.S01E04.WEB-DL"),
            [(1, 1), (1, 2), (1, 4)]
        );
        assert!(episode_set("Show.Season.01.1080p").is_empty());
    }
}
