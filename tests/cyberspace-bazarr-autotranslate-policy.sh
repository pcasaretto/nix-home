#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

nix eval --json .#nixosConfigurations.cyberspace.config --apply 'c: {
  service = builtins.hasAttr "bazarr-autotranslate" c.systemd.services;
  timer = builtins.hasAttr "bazarr-autotranslate" c.systemd.timers;
  user = c.systemd.services.bazarr-autotranslate.serviceConfig.User or "";
  group = c.systemd.services.bazarr-autotranslate.serviceConfig.Group or "";
  groups = c.systemd.services.bazarr-autotranslate.serviceConfig.SupplementaryGroups or [];
  requires = c.systemd.services.bazarr-autotranslate.requires or [];
  path = map toString (c.systemd.services.bazarr-autotranslate.path or []);
  env = c.systemd.services.bazarr-autotranslate.environment or {};
  script = c.systemd.services.bazarr-autotranslate.script or "";
  onCalendar = c.systemd.timers.bazarr-autotranslate.timerConfig.OnCalendar or "";
  persistent = c.systemd.timers.bazarr-autotranslate.timerConfig.Persistent or false;
  timerWantedBy = c.systemd.timers.bazarr-autotranslate.wantedBy or [];
  queueService = builtins.hasAttr "bazarr-autotranslate-queue" c.systemd.services;
  queuePath = builtins.hasAttr "bazarr-autotranslate-queue" c.systemd.paths;
  queueUnit = c.systemd.paths.bazarr-autotranslate-queue.pathConfig.Unit or "";
  queueDir = c.systemd.paths.bazarr-autotranslate-queue.pathConfig.DirectoryNotEmpty or "";
  queueUser = c.systemd.services.bazarr-autotranslate-queue.serviceConfig.User or "";
  queueScript = c.systemd.services.bazarr-autotranslate-queue.script or "";
  tmpfiles = c.systemd.tmpfiles.rules or [];
  sonarrSetup = c.systemd.services.sonarr-setup.script or "";
  radarrSetup = c.systemd.services.radarr-setup.script or "";
}' | jq -e '
  .service and .timer and
  (.user == "pcasaretto") and (.group == "users") and
  (.groups | index("media") != null) and (.groups | index("external") != null) and
  (.requires | index("mnt-external.mount") != null) and
  (.requires | index("nas-storage-init.service") != null) and
  (.path | any(test("omp-"))) and
  (.path | any(test("ffmpeg-headless"))) and
  (.env.BAZARR_AUTOTRANSLATE_TARGET == "pt-BR") and
  (.env.BAZARR_AUTOTRANSLATE_SOURCE == "en") and
  (.env.BAZARR_AUTOTRANSLATE_MODEL | startswith("fireworks/")) and
  ((.env.BAZARR_AUTOTRANSLATE_MAX_ITEMS | tonumber) >= 1) and
  (.script | contains("bazarr-autotranslate.py")) and
  (.onCalendar == "hourly") and .persistent and
  (.timerWantedBy | index("timers.target") != null) and
  .queueService and .queuePath and
  (.queueUnit == "bazarr-autotranslate-queue.service") and
  (.queueDir == "/var/lib/bazarr-autotranslate/queue") and
  (.queueUser == "pcasaretto") and
  (.queueScript | contains("--only")) and
  (.tmpfiles | any(test("bazarr-autotranslate/queue"))) and
  (.sonarrSetup | contains("Bazarr Autotranslate")) and
  (.sonarrSetup | contains("bazarr-autotranslate-import.sh")) and
  (.radarrSetup | contains("Bazarr Autotranslate")) and
  (.radarrSetup | contains("bazarr-autotranslate-import.sh"))
' >/dev/null
printf 'bazarr autotranslate policy checks passed\n'
