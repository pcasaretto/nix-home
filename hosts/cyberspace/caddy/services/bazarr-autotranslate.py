#!/usr/bin/env python3
"""Fill missing pt-BR subtitles by translating English tracks with the omp harness.

Bazarr can translate an *external* subtitle on demand, but it does not fall back
to an embedded English track when no pt-BR subtitle exists.  This companion job
walks the media tree, finds videos whose target-language subtitle is missing,
takes the best English source (external file first, then embedded track),
translates it in small SRT batches through a cheap model running in omp, and
writes the result next to the video.

The job is intentionally independent from Bazarr's HTTP API: it only needs the
media mount and a working omp profile.  Bazarr indexes the new files on its next
disk scan.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Sequence

VIDEO_EXTENSIONS = frozenset(
    {".mkv", ".mp4", ".m4v", ".avi", ".mov", ".webm", ".ts", ".m2ts"}
)
SUBTITLE_EXTENSIONS = frozenset({".srt", ".ass", ".ssa", ".vtt"})

# Bazarr accepts all of these suffixes for Brazilian Portuguese.
TARGET_SUFFIXES = {
    "pt-BR": ("pt-BR", "pob", "pb"),
    "pt": ("pt", "por"),
    "en": ("en", "eng", "en-US", "en-GB"),
}
# SOURCE_SUFFIXES is the ordered preference for a translation source.
SOURCE_SUFFIXES = {
    "en": ("en", "eng", "en-US", "en-GB"),
    "pt-BR": ("pt-BR", "pob", "pb"),
}

SKIP_DIR_NAMES = frozenset({"@eadir", "#recycle", ".recycle", "node_modules"})
BITMAP_SUBTITLE_CODECS = frozenset(
    {"hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"}
)

SYSTEM_PROMPT = (
    "You are a professional subtitle translator. Translate subtitle text from "
    "the source language to Brazilian Portuguese. Keep each cue's number and "
    "timestamp line exactly as given. Never merge, split, reorder, add, or drop "
    "cues. Preserve line breaks that carry meaning, keep proper nouns, and write "
    "natural, concise on-screen Portuguese without summarizing or omitting "
    "words. Output only SRT blocks, without commentary or code fences."
)

TIMING_LINE = re.compile(r"^\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}")
LANGUAGE_TAG = re.compile(r"[a-zA-Z]{2,3}(?:-[a-zA-Z]{2,4})?")


class TranslationError(RuntimeError):
    """Raised when a batch cannot be translated without losing cues."""


@dataclass(frozen=True)
class Cue:
    index: int
    timing: str
    text: str


@dataclass(frozen=True)
class Source:
    path: Path
    origin: str
    embedded_index: int | None = None


def parse_srt(raw: str) -> list[Cue]:
    """Parse UTF-8 SRT text, tolerating BOM, CRLF, and missing cue numbers."""
    raw = raw.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    blocks = re.split(r"\n[ \t]*\n", raw.strip())
    cues: list[Cue] = []
    for block in blocks:
        if not block.strip():
            continue
        lines = block.split("\n")
        index: int | None = None
        if lines and lines[0].strip().isdigit():
            index = int(lines[0].strip())
            lines = lines[1:]
        if not lines or not TIMING_LINE.match(lines[0]):
            raise ValueError(f"invalid SRT block: {block[:80]!r}")
        timing = lines[0].strip()
        text = "\n".join(lines[1:]).strip("\n")
        if not text.strip():
            raise ValueError(f"empty SRT cue at {timing}")
        cues.append(Cue(index if index is not None else len(cues) + 1, timing, text))
    if not cues:
        raise ValueError("empty subtitle file")
    return cues


def render_srt(cues: Sequence[Cue]) -> str:
    return "\n\n".join(f"{cue.index}\n{cue.timing}\n{cue.text}" for cue in cues) + "\n"


def strip_model_noise(text: str) -> str:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*\n?", "", text)
        text = re.sub(r"\n?```\s*$", "", text)
    # Some harness versions print this progress line on stdout.
    for prefix in ("Working...\n", "Working…\n"):
        if text.startswith(prefix):
            text = text[len(prefix) :].lstrip()
    return text.strip()


def batch_cues(cues: Sequence[Cue], max_cues: int, max_chars: int) -> list[list[Cue]]:
    batches: list[list[Cue]] = []
    current: list[Cue] = []
    current_chars = 0
    for cue in cues:
        size = len(cue.text) + len(cue.timing) + 16
        if current and (len(current) >= max_cues or current_chars + size > max_chars):
            batches.append(current)
            current = []
            current_chars = 0
        current.append(cue)
        current_chars += size
    if current:
        batches.append(current)
    return batches


def translate_cues(
    cues: Sequence[Cue],
    translate: Callable[[str], str],
    *,
    max_cues: int = 40,
    max_chars: int = 6000,
    attempts: int = 3,
) -> list[Cue]:
    """Translate cues in batches; timings always come from the original cues."""
    translated: list[Cue] = []
    for batch in batch_cues(cues, max_cues, max_chars):
        wanted = {cue.index for cue in batch}
        prompt = (
            "Translate the following SRT batch into Brazilian Portuguese. "
            "Return only the translated SRT with the same cue numbers and "
            "timestamp lines.\n\n" + render_srt(batch)
        )
        last_error: Exception | None = None
        for attempt in range(1, attempts + 1):
            try:
                response = strip_model_noise(translate(prompt))
                parsed = parse_srt(response)
                by_index = {cue.index: cue for cue in parsed}
                if set(by_index) != wanted:
                    raise TranslationError(
                        f"cue set changed: wanted {sorted(wanted)}, got {sorted(by_index)}"
                    )
                if any(not by_index[cue.index].text.strip() for cue in batch):
                    raise TranslationError("empty translated cue")
                translated.extend(
                    Cue(cue.index, cue.timing, by_index[cue.index].text)
                    for cue in batch
                )
                last_error = None
                break
            except Exception as exc:  # malformed model output is retryable
                last_error = exc
        if last_error is not None:
            raise TranslationError(
                f"translation batch failed after {attempts} attempts: {last_error}"
            )
    if len(translated) != len(cues):
        raise TranslationError(
            f"translated cue count {len(translated)} does not match source {len(cues)}"
        )
    return translated


def parse_language_tag(filename: str, video_stem: str) -> str | None:
    """Return the language suffix of a sidecar subtitle for this video."""
    if not filename.startswith(video_stem + "."):
        return None
    suffix = filename[len(video_stem) + 1 :]
    suffix = re.sub(r"\.?(srt|ass|ssa|vtt)$", "", suffix, flags=re.IGNORECASE)
    suffix = re.sub(r"\.(hi|forced|cc|sdh)$", "", suffix, flags=re.IGNORECASE)
    if not suffix:
        return None
    match = LANGUAGE_TAG.fullmatch(suffix)
    return match.group(0) if match else None


def target_exists(video: Path, target_lang: str) -> bool:
    wanted = {tag.lower() for tag in TARGET_SUFFIXES.get(target_lang, (target_lang,))}
    for entry in video.parent.iterdir():
        if not entry.is_file() or entry.stat().st_size == 0:
            continue
        if entry.suffix.lower() not in SUBTITLE_EXTENSIONS:
            continue
        language = parse_language_tag(entry.name, video.stem)
        if language and language.lower() in wanted:
            return True
    return False


def pick_external_source(video: Path, source_lang: str) -> Source | None:
    """Pick the best sidecar English subtitle, preferring non-HI, non-forced."""
    candidates: list[tuple[int, Path]] = []
    wanted = tuple(tag.lower() for tag in SOURCE_SUFFIXES.get(source_lang, (source_lang,)))
    for entry in video.parent.iterdir():
        if not entry.is_file():
            continue
        lang = parse_language_tag(entry.name, video.stem)
        if lang is None or lang.lower() not in wanted:
            continue
        name = entry.name.lower()
        rank = 0
        for marker in (".hi.", ".cc.", ".sdh."):
            if marker in name:
                rank += 4
                break
        if name.endswith((".hi.srt", ".cc.srt", ".sdh.srt")):
            rank += 4
        if ".forced." in name or name.endswith(".forced.srt"):
            rank += 2
        if entry.suffix.lower() != ".srt":
            rank += 1
        candidates.append((rank, entry))
    if not candidates:
        return None
    return Source(sorted(candidates, key=lambda item: (item[0], item[1].name))[0][1], "external")


def probe_embedded(video: Path, ffprobe: str) -> list[dict]:
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "s",
            "-show_entries",
            "stream=index,codec_name:stream_tags=language,title",
            "-of",
            "json",
            str(video),
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or "ffprobe failed")
    try:
        return json.loads(proc.stdout).get("streams", [])
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"ffprobe returned invalid JSON: {exc}") from None


def choose_embedded_track(streams: Iterable[dict], source_lang: str) -> int | None:
    wanted = {tag.lower() for tag in SOURCE_SUFFIXES.get(source_lang, (source_lang,))}
    scored: list[tuple[int, int]] = []
    for stream in streams:
        if str(stream.get("codec_name", "")).lower() in BITMAP_SUBTITLE_CODECS:
            continue
        tags = stream.get("tags") or {}
        language = str(tags.get("language", "")).lower()
        if language not in wanted:
            continue
        title = str(tags.get("title", "")).lower()
        rank = 0
        if "commentary" in title:
            continue
        if "sdh" in title or "hearing" in title:
            rank += 4
        if "forced" in title:
            rank += 2
        scored.append((rank, int(stream["index"])))
    if not scored:
        return None
    return sorted(scored)[0][1]


def extract_subtitle(
    video: Path, stream_index: int, destination: Path, ffmpeg: str
) -> None:
    proc = subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-y",
            "-i",
            str(video),
            "-map",
            f"0:{stream_index}",
            "-c:s",
            "srt",
            str(destination),
        ],
        capture_output=True,
        text=True,
        timeout=900,
    )
    if proc.returncode != 0 or not destination.is_file() or destination.stat().st_size == 0:
        raise RuntimeError(proc.stderr.strip() or "ffmpeg produced no subtitle")


def convert_external(source: Path, destination: Path, ffmpeg: str) -> None:
    if source.suffix.lower() == ".srt":
        shutil.copyfile(source, destination)
        return
    proc = subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-y",
            "-i",
            str(source),
            "-c:s",
            "srt",
            str(destination),
        ],
        capture_output=True,
        text=True,
        timeout=300,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or "ffmpeg conversion failed")


def write_atomic(path: Path, content: str) -> bool:
    """Write content unless the target already exists; return whether it wrote.

    Bazarr may download or save a subtitle while a translation batch is running.
    Creating the final name with a hard link makes the existence check and the
    write one atomic operation, so a late Bazarr result is never overwritten.
    """
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with open(temporary, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
        os.chmod(temporary, 0o664)
        try:
            os.link(temporary, path)
        except FileExistsError:
            return False
        except OSError:
            # Some network filesystems reject hard links; keep the no-clobber
            # check and fall back to an atomic rename.
            if path.exists():
                return False
            os.replace(temporary, path)
        return True
    finally:
        if temporary.exists():
            temporary.unlink()


def iter_videos(roots: Sequence[Path]) -> Iterable[Path]:
    for root in roots:
        if root.is_file():
            yield root
            continue
        for directory, dirnames, filenames in os.walk(root):
            dirnames[:] = [name for name in dirnames if name.lower() not in SKIP_DIR_NAMES]
            for filename in filenames:
                path = Path(directory) / filename
                if path.suffix.lower() in VIDEO_EXTENSIONS:
                    yield path


def process_video(
    video: Path,
    *,
    target_lang: str,
    source_lang: str,
    translate: Callable[[str], str],
    ffprobe: str,
    ffmpeg: str,
    dry_run: bool = False,
) -> bool:
    """Translate one video. Returns True when a new subtitle was written."""
    if target_exists(video, target_lang):
        return False

    source = pick_external_source(video, source_lang)
    embedded: int | None = None
    if source is None:
        embedded = choose_embedded_track(probe_embedded(video, ffprobe), source_lang)
        if embedded is None:
            return False

    target_suffix = TARGET_SUFFIXES.get(target_lang, (target_lang,))[0]
    target = video.with_name(f"{video.stem}.{target_suffix}.srt")
    print(f"translate {video} -> {target} ({source.origin if source else 'embedded'})")
    if dry_run:
        return False

    with tempfile.TemporaryDirectory(prefix="bazarr-autotranslate-") as directory:
        scratch = Path(directory) / "source.srt"
        if source is not None:
            convert_external(source.path, scratch, ffmpeg)
        else:
            extract_subtitle(video, embedded, scratch, ffmpeg)
        cues = parse_srt(scratch.read_text(encoding="utf-8", errors="replace"))
        translated = translate_cues(cues, translate)
        if target_exists(video, target_lang):
            print(f"keep    {target} (appeared during translation)")
            return False
        if not write_atomic(target, render_srt(translated)):
            print(f"keep    {target} (appeared during translation)")
            return False
    print(f"wrote   {target} ({len(translated)} cues)")
    return True


def run_omp(
    prompt: str, *, omp: str, model: str, timeout: int, cwd: Path
) -> str:
    command = [
        omp,
        "-p",
        "--no-session",
        "--no-tools",
        "--no-skills",
        "--no-rules",
        "--no-context-files",
        "--no-extensions",
        "--no-lsp",
        "--model",
        model,
        "--system-prompt",
        SYSTEM_PROMPT,
        prompt,
    ]
    proc = subprocess.run(
        command, capture_output=True, text=True, timeout=timeout, cwd=cwd
    )
    if proc.returncode != 0:
        raise TranslationError(
            f"omp exited {proc.returncode}: {proc.stderr.strip()[:500]}"
        )
    return proc.stdout


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        action="append",
        default=[],
        help="media root to scan (repeatable; default $BAZARR_MEDIA_ROOT or /mnt/external/media)",
    )
    parser.add_argument(
        "--only",
        action="append",
        default=[],
        help="process only this video file or directory (repeatable)",
    )
    parser.add_argument("--target-lang", default=os.environ.get("BAZARR_AUTOTRANSLATE_TARGET", "pt-BR"))
    parser.add_argument("--source-lang", default=os.environ.get("BAZARR_AUTOTRANSLATE_SOURCE", "en"))
    parser.add_argument(
        "--max-items",
        type=int,
        default=int(os.environ.get("BAZARR_AUTOTRANSLATE_MAX_ITEMS", "2")),
        help="stop after this many written subtitles (0 = unlimited)",
    )
    parser.add_argument(
        "--min-size-mb",
        type=int,
        default=int(os.environ.get("BAZARR_AUTOTRANSLATE_MIN_SIZE_MB", "50")),
        help="ignore sample-sized videos",
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--omp", default=os.environ.get("BAZARR_AUTOTRANSLATE_OMP", "omp"))
    parser.add_argument(
        "--model",
        default=os.environ.get(
            "BAZARR_AUTOTRANSLATE_MODEL", "fireworks/deepseek-v4.1-flash-1017"
        ),
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=int(os.environ.get("BAZARR_AUTOTRANSLATE_TIMEOUT", "180")),
        help="per-batch omp timeout in seconds",
    )
    parser.add_argument("--ffprobe", default=os.environ.get("BAZARR_FFPROBE", "ffprobe"))
    parser.add_argument("--ffmpeg", default=os.environ.get("BAZARR_FFMPEG", "ffmpeg"))
    args = parser.parse_args(argv)

    roots = [Path(p) for p in (args.only or args.root or [os.environ.get("BAZARR_MEDIA_ROOT", "/mnt/external/media")])]
    missing_tools = [
        tool
        for tool in (args.omp,)
        if shutil.which(tool) is None and not Path(tool).is_file()
    ]
    if missing_tools:
        print(f"missing tools: {', '.join(missing_tools)}", file=sys.stderr)
        return 2

    with tempfile.TemporaryDirectory(prefix="bazarr-autotranslate-cwd-") as cwd:
        def translate(prompt: str) -> str:
            return run_omp(
                prompt,
                omp=args.omp,
                model=args.model,
                timeout=args.timeout,
                cwd=Path(cwd),
            )

        videos = []
        seen = set()
        for video in iter_videos(roots):
            if not video.is_file() or video.stat().st_size < args.min_size_mb * 1024 * 1024:
                continue
            resolved = video.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            videos.append(video)
        # Newest first so a fresh episode is handled before a library backlog.
        videos.sort(key=lambda path: path.stat().st_mtime, reverse=True)

        written = 0
        failed = 0
        for video in videos:
            if args.max_items and written >= args.max_items:
                break
            try:
                if process_video(
                    video,
                    target_lang=args.target_lang,
                    source_lang=args.source_lang,
                    translate=translate,
                    ffprobe=args.ffprobe,
                    ffmpeg=args.ffmpeg,
                    dry_run=args.dry_run,
                ):
                    written += 1
            except Exception as exc:
                failed += 1
                print(f"skip    {video}: {exc}", file=sys.stderr)
        print(f"done: {written} translated, {failed} failed")
        return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
