# Bazarr pt-BR autotranslation

Bazarr's translation tool only accepts an external subtitle file. When a
provider has English but no `pt-BR` subtitle, and the episode only carries
English *embedded* tracks, Bazarr reports the Portuguese subtitle as missing
forever. It has no "translate from English" fallback in language profiles.

`bazarr-autotranslate` is a companion systemd timer that fills that gap:

1. Scan `/mnt/external/media` newest-first for videos without a non-empty
   `pt-BR` sidecar (`.pt-BR`, `.pob`, or `.pb`, including `.hi` variants).
2. Pick an English source: a sidecar `.en/.eng/.en-US` file first, otherwise the
   best embedded `eng` track (plain English before SDH).
3. Extract/normalize the source to SRT.
4. Translate 40-cue batches with the `omp` harness and the cheap
   `fireworks/deepseek-v4.1-flash-1017` model. Timestamps always come from the
   original subtitle, so a model response can never shift sync.
5. Write `<video>.pt-BR.srt` atomically next to the video.

Bazarr indexes the new file on its next disk scan. The job does not call
Bazarr's API and does not need Bazarr credentials.

## Operations

```bash
# Dry run over the whole library (prints planned work only).
systemctl start bazarr-autotranslate.service --no-block   # normal, capped at 2 items
sudo systemctl status bazarr-autotranslate.service
journalctl -u bazarr-autotranslate.service -n 50

# Translate one file now (run from the repository root as pcasaretto).
python3 hosts/cyberspace/caddy/services/bazarr-autotranslate.py \
  --only "/mnt/external/media/tv/Show/Season 1/Episode.mkv" \
  --max-items 1 --dry-run
```

`BAZARR_AUTOTRANSLATE_MAX_ITEMS` (default `2`) caps work per run so a backlog is
filled gradually. Set it to `0` for an unbounded manual run. The unit runs as
`pcasaretto` because the `omp` profile lives in that home directory; it has the
`media` and `external` groups for the existing media tree.

## Concurrency with Bazarr

- The job does not take over Bazarr's search. Bazarr may still search for pt-BR
  at the same time; that is fine, and a native subtitle found by Bazarr is
  normally better than a translation.
- Bazarr may finish a download while a translation batch is running. The job
  rechecks for any non-empty `.pt-BR`, `.pob`, or `.pb` sidecar after the batch
  and installs its file with an atomic hard link, so it never overwrites a
  subtitle that appeared in the meantime.
- If Bazarr later upgrades a translated subtitle with a native one, Bazarr's
  normal upgrade rules apply. The companion job does not fight that.
- The job does not use Bazarr's history, wanted list, or translator settings,
  so the two can occasionally search the same episode in the same window. The
  work is capped at two items per run to keep that overlap small.

## Scope and failure behavior

- Cue numbers, cue count, and timestamps are validated after every model call.
  A malformed response is retried up to three times; the file is not written if
  the batch still loses or invents cues.
- If neither an English sidecar nor an English embedded track exists, the video
  is skipped.
- A failed item is logged and the job continues with the next one. The unit
  exits non-zero when any item failed so the journal is easy to monitor.
- Translation quality is machine translation. The model prompt preserves proper
  nouns and on-screen brevity, but it is not a substitute for a human pass on
  dialogue-heavy scenes.
