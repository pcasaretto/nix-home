"""Unit tests for the pt-BR autotranslate companion job.

Run from the repository root with any Python 3 interpreter:
    python3 tests/bazarr-autotranslate.py
"""

import importlib.util
import json
import os
import stat
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "hosts/cyberspace/caddy/services/bazarr-autotranslate.py"
)


def load_module():
    spec = importlib.util.spec_from_file_location("bazarr_autotranslate", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


bat = load_module()


def fake_translate(prompt):
    srt = prompt.split("\n\n", 1)[1]
    cues = bat.parse_srt(srt)
    return bat.render_srt(
        [bat.Cue(cue.index, cue.timing, "PT " + cue.text) for cue in cues]
    )


class SrtTests(unittest.TestCase):
    def test_roundtrip(self):
        source = (
            "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n"
            "2\n00:00:03,000 --> 00:00:04,000\n- Hi\n- there\n"
        )
        cues = bat.parse_srt(source)
        self.assertEqual([cue.index for cue in cues], [1, 2])
        self.assertEqual(cues[1].text, "- Hi\n- there")
        self.assertEqual(bat.parse_srt(bat.render_srt(cues)), cues)

    def test_bom_and_crlf(self):
        cues = bat.parse_srt("\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\nHi\r\n")
        self.assertEqual(cues[0].text, "Hi")

    def test_rejects_malformed(self):
        with self.assertRaises(ValueError):
            bat.parse_srt("not an srt")
        with self.assertRaises(ValueError):
            bat.parse_srt("1\n00:00:01,000 --> 00:00:02,000\n\n")

    def test_batches_respect_limits(self):
        cues = [bat.Cue(i, "00:00:01,000 --> 00:00:02,000", "x" * 10) for i in range(1, 101)]
        batches = bat.batch_cues(cues, max_cues=30, max_chars=10_000)
        self.assertEqual(sum(len(batch) for batch in batches), 100)
        self.assertTrue(all(len(batch) <= 30 for batch in batches))


class TranslationTests(unittest.TestCase):
    def test_translate_preserves_timings(self):
        cues = bat.parse_srt(
            "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n"
            "2\n00:00:03,000 --> 00:00:04,000\nGoodbye\n"
        )
        translated = bat.translate_cues(cues, fake_translate)
        self.assertEqual([cue.timing for cue in translated], [cue.timing for cue in cues])
        self.assertEqual([cue.text for cue in translated], ["PT Hello", "PT Goodbye"])

    def test_rejects_dropped_cue(self):
        cues = bat.parse_srt(
            "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n"
            "2\n00:00:03,000 --> 00:00:04,000\nGoodbye\n"
        )

        def drops_one(prompt):
            return "1\n00:00:01,000 --> 00:00:02,000\nOlá\n"

        with self.assertRaises(bat.TranslationError):
            bat.translate_cues(cues, drops_one, attempts=1)

    def test_strips_code_fences(self):
        cues = [bat.Cue(1, "00:00:01,000 --> 00:00:02,000", "Hello")]
        translated = bat.translate_cues(
            cues, lambda prompt: "```srt\n1\n00:00:01,000 --> 00:00:02,000\nOlá\n```"
        )
        self.assertEqual(translated[0].text, "Olá")


class DiscoveryTests(unittest.TestCase):
    def test_language_tags(self):
        stem = "Show.S01E01"
        self.assertEqual(bat.parse_language_tag("Show.S01E01.pt-BR.srt", stem), "pt-BR")
        self.assertEqual(bat.parse_language_tag("Show.S01E01.pt-BR.hi.srt", stem), "pt-BR")
        self.assertEqual(bat.parse_language_tag("Show.S01E01.en-US.srt", stem), "en-US")
        self.assertEqual(bat.parse_language_tag("Show.S01E01.en.cc.srt", stem), "en")
        self.assertEqual(bat.parse_language_tag("Show.S01E01.en.sdh.srt", stem), "en")
        self.assertIsNone(bat.parse_language_tag("Another.Show.en.srt", stem))
        self.assertIsNone(bat.parse_language_tag("Show.S01E01.srt", stem))

    def test_target_exists(self):
        with tempfile.TemporaryDirectory() as directory:
            video = Path(directory) / "Movie.mkv"
            video.touch()
            self.assertFalse(bat.target_exists(video, "pt-BR"))
            (Path(directory) / "Movie.pob.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nOlá\n")
            self.assertTrue(bat.target_exists(video, "pt-BR"))
            (Path(directory) / "Movie.pob.srt").write_text("")
            self.assertFalse(bat.target_exists(video, "pt-BR"))
            (Path(directory) / "Movie.pt-BR.hi.srt").write_text("x")
            self.assertTrue(bat.target_exists(video, "pt-BR"))

    def test_prefers_non_hi_external_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "Movie.mkv"
            video.touch()
            for name in ("Movie.en.hi.srt", "Movie.en.forced.srt", "Movie.en.srt"):
                (root / name).write_text("1\n00:00:01,000 --> 00:00:02,000\nHi\n")
            source = bat.pick_external_source(video, "en")
            self.assertEqual(source.path.name, "Movie.en.srt")
            self.assertEqual(source.origin, "external")

    def test_embedded_track_prefers_plain_english(self):
        streams = [
            {"index": 2, "tags": {"language": "eng"}},
            {"index": 3, "tags": {"language": "eng", "title": "SDH"}},
            {"index": 4, "tags": {"language": "eng", "title": "Commentary"}},
        ]
        self.assertEqual(bat.choose_embedded_track(streams, "en"), 2)
        self.assertIsNone(
            bat.choose_embedded_track(
                [{"index": 5, "tags": {"language": "eng", "title": "Commentary"}}], "en"
            )
        )

    def test_embedded_track_skips_bitmap_subtitles(self):
        streams = [
            {"index": 2, "codec_name": "hdmv_pgs_subtitle", "tags": {"language": "eng"}},
            {"index": 3, "codec_name": "subrip", "tags": {"language": "eng"}},
        ]
        self.assertEqual(bat.choose_embedded_track(streams, "en"), 3)


class ProcessTests(unittest.TestCase):
    def test_write_atomic_does_not_clobber(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "Movie.pt-BR.srt"
            target.write_text("existing\n")
            self.assertFalse(bat.write_atomic(target, "replacement\n"))
            self.assertEqual(target.read_text(), "existing\n")
            self.assertEqual(
                [path.name for path in Path(directory).iterdir()], [target.name]
            )

    def test_target_written_during_translation_wins(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "Movie.mkv"
            video.touch()
            (root / "Movie.en.srt").write_text(
                "1\n00:00:01,000 --> 00:00:02,000\nHello\n"
            )

            def bazarr_finishes_first(prompt):
                (root / "Movie.pob.srt").write_text(
                    "1\n00:00:01,000 --> 00:00:02,000\nOlá\n"
                )
                return fake_translate(prompt)

            self.assertFalse(
                bat.process_video(
                    video,
                    target_lang="pt-BR",
                    source_lang="en",
                    translate=bazarr_finishes_first,
                    ffprobe="unused",
                    ffmpeg="unused",
                )
            )
            self.assertFalse((root / "Movie.pt-BR.srt").exists())
            self.assertEqual(
                (root / "Movie.pob.srt").read_text(),
                "1\n00:00:01,000 --> 00:00:02,000\nOlá\n",
            )

    def test_external_source_writes_target_once(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "Movie.mkv"
            video.touch()
            (root / "Movie.en.srt").write_text(
                "1\n00:00:01,000 --> 00:00:02,000\nHello\n"
            )
            arguments = dict(
                target_lang="pt-BR",
                source_lang="en",
                translate=fake_translate,
                ffprobe="unused",
                ffmpeg="unused",
            )
            self.assertTrue(bat.process_video(video, **arguments))
            target = root / "Movie.pt-BR.srt"
            self.assertEqual(
                target.read_text(),
                "1\n00:00:01,000 --> 00:00:02,000\nPT Hello\n",
            )
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o664)
            before = target.read_bytes()
            self.assertFalse(bat.process_video(video, **arguments))
            self.assertEqual(target.read_bytes(), before)

    def test_embedded_source_uses_ffprobe_and_ffmpeg(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "Show.mkv"
            video.touch()
            ffprobe = root / "ffprobe"
            ffprobe.write_text(
                "#!/bin/sh\n"
                + "printf '%s' '"
                + json.dumps({"streams": [{"index": 2, "tags": {"language": "eng"}}]})
                + "'\n"
            )
            ffmpeg = root / "ffmpeg"
            ffmpeg.write_text(
                textwrap.dedent(
                    """\
                    #!/bin/sh
                    for last; do :; done
                    printf '1\\n00:00:01,000 --> 00:00:02,000\\nHello\\n' > "$last"
                    """
                )
            )
            for tool in (ffprobe, ffmpeg):
                tool.chmod(0o755)
            self.assertTrue(
                bat.process_video(
                    video,
                    target_lang="pt-BR",
                    source_lang="en",
                    translate=fake_translate,
                    ffprobe=str(ffprobe),
                    ffmpeg=str(ffmpeg),
                )
            )
            target = root / "Show.pt-BR.srt"
            self.assertIn("PT Hello", target.read_text())

    def test_dry_run_does_not_write(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "Movie.mkv"
            video.touch()
            (root / "Movie.en.srt").write_text(
                "1\n00:00:01,000 --> 00:00:02,000\nHello\n"
            )
            self.assertFalse(
                bat.process_video(
                    video,
                    target_lang="pt-BR",
                    source_lang="en",
                    translate=fake_translate,
                    ffprobe="unused",
                    ffmpeg="unused",
                    dry_run=True,
                )
            )
            self.assertFalse((root / "Movie.pt-BR.srt").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
