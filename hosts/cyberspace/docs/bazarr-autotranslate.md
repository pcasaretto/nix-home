# Bazarr pt-BR autotranslation

Bazarr's translation tool only accepts an external subtitle file. When a
provider has English but no `pt-BR` subtitle, and the episode only carries
English *embedded* tracks, Bazarr reports the Portuguese subtitle as missing
forever. It has no "translate from English" fallback in language profiles.

Bazarr has no general plugin API. Its extension points are subtitle providers,
Sonarr/Radarr webhooks, and the post-processing command. None of them exposes a
"search finished with nothing, now translate" hook, so this job stays outside
Bazarr.

`bazarr-autotranslate` has two triggers:

- **Import event:** Sonarr and Radarr run
  `bazarr-autotranslate-import.sh` as a Custom Script connection. It appends the
  imported media path to a local spool; a systemd `.path` unit starts the queue
  worker immediately. This is the low-latency path for new media.
- **Hourly backlog scan:** the timer scans the media tree newest-first and fills
  anything the import event missed, including files that predate this job.

The companion job then:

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
# Backlog scan now (capped at 2 items).
systemctl start bazarr-autotranslate.service
systemctl status bazarr-autotranslate.service
journalctl -u bazarr-autotranslate.service -n 50

# Event worker (started by the media spool path unit).
systemctl status bazarr-autotranslate-queue.service
systemctl status bazarr-autotranslate-queue.path
journalctl -u bazarr-autotranslate-queue.service -n 50
```

The Sonarr/Radarr setup units register the Custom Script connection once:

```bash
journalctl -u sonarr-setup -u radarr-setup | grep -i autotranslate
```

`BAZARR_AUTOTRANSLATE_MAX_ITEMS` (default `2`) caps backlog work per run.
Import events are translated individually and are not subject to that cap.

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
