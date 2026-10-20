{ lib, stdenvNoCC }:

stdenvNoCC.mkDerivation {
  pname = "razer-control";
  version = "0.1.0";

  src = lib.cleanSourceWith {
    src = ../../apps/razer-control;
    filter = path: type:
      !(builtins.elem (baseNameOf path) [
        "node_modules"
        "dist"
        "artifacts"
        "test-results"
        "playwright-report"
      ]);
  };

  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp index.html "$out/"
    cp -r src "$out/"
    runHook postInstall
  '';

  meta = {
    description = "Browser-only Razer DeathAdder Essential configurator";
    homepage = "https://github.com/openrazer/openrazer";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.unix;
  };
}
