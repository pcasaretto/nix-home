# Subtitle Manager

Sonarr and Radarr `Subtitle Manager` Connect entries enqueue only the imported or upgraded file. Their Test buttons check the worker socket without creating jobs. Starting the worker resumes uncompleted jobs; it does not scan either library.

## Before deployment

Add the SOPS key `subtitle-manager-accounts` to the private cyberspace YAML and update the `mysecrets` flake input pin. The encrypted value must be a JSON string with these fields:

- `opensubtitles.api_key`, `opensubtitles.username`, `opensubtitles.password`
- `legendasnet.email`, `legendasnet.password`
- `openwebui.token` (an Open WebUI API key authorized for chat completions)

Check the Open WebUI connection's exact model ID. The default is `accounts/fireworks/models/deepseek-v4p1-flash-1017`; set `services.cyberspace.subtitleManager.model` if the connection prefixes it. Translations use that gateway and can send dialogue to Fireworks. The worker does not send files, paths, or timestamps to the model.

Do not copy credentials from Sublarr. `/var/lib/sublarr` and existing subtitles remain untouched. The old Caddy route and container disappear only after a reviewed NixOS deployment. After deployment, Test both Connect entries and then check one already imported episode without translation first:

```sh
subs explain Outlander
subs search Outlander --episode S01E01  # substitute the actual imported episode
```

Use `sonarr:SERIES_ID` or `radarr:MOVIE_ID` if a title is ambiguous. `subs explain` reports current coverage and the recorded phase, decisions, and next action without querying providers. Explicit `search` requests for existing files use providers only unless `--translate` is supplied. Import and upgrade events can translate local foreign dialogue when neither provider supplies a usable match. No OCR, foreign subtitle downloads, or transcription.

An installed subtitle is `<video-stem>.pt-BR.srt`. An existing subtitle is never replaced. If an upgrade reuses the video path and leaves a tool-authored sidecar from the old file, review and move the sidecar manually before retrying. Verify selection and timing at the first and last dialogue in Jellyfin after installation.

Worker state: `/var/lib/subtitle-manager/jobs.sqlite3`. `subtitle-control` grants access to the local socket, not to the state directory or credentials. Inspect `journalctl -u subtitle-manager -u subtitle-manager-sonarr-setup -u subtitle-manager-radarr-setup` for startup and registration errors.
