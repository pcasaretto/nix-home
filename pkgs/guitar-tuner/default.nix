{ lib, buildNpmPackage, nodejs_22 }:
buildNpmPackage {
  pname = "guitar-tuner";
  version = "0.1.0";
  src = lib.cleanSourceWith {
    src = ../../apps/guitar-tuner;
    filter = path: type:
      !(builtins.elem (baseNameOf path) [ "node_modules" "dist" "artifacts" "test-results" "playwright-report" ]);
  };
  nodejs = nodejs_22;
  npmDepsHash = "sha256-E8EMGhHsHalrcLwQFjKPsh2W7isYqqluz0VA1G8kUO8=";
  npmBuildScript = "build";
  doCheck = true;
  checkPhase = ''
    runHook preCheck
    npm run check
    npm test
    runHook postCheck
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -r dist/. "$out/"
    runHook postInstall
  '';
  meta = {
    description = "Overtone: private browser-local GPU-assisted guitar tuner";
    platforms = lib.platforms.unix;
  };
}
