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
  (.timerWantedBy | index("timers.target") != null)
' >/dev/null
printf 'bazarr autotranslate policy checks passed\n'
