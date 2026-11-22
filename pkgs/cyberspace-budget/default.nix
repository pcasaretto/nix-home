{ lib, buildNpmPackage, nodejs_22, makeWrapper, poppler-utils }:
buildNpmPackage {
  pname = "cyberspace-budget";
  version = "0.1.0";
  src = lib.cleanSourceWith {
    src = ./app;
    filter = path: type:
      let
        base = baseNameOf path;
        relative = lib.removePrefix (toString ./app + "/") (toString path);
        excluded = [ "node_modules" "dist" "dist-web" "artifacts" "test-results" "playwright-report" "coverage" ];
      in
        !(builtins.any (part: builtins.elem part excluded) (lib.splitString "/" relative))
        && !(type == "regular" && lib.hasSuffix ".png" base && lib.hasInfix "artifacts/" relative);
  };
  nodejs = nodejs_22;
  npmDepsHash = "sha256-WXHs1j7jBv5Y6r+jUJRA0UrAa5jHDL5NEfPcdxmokIM=";
  npmBuildScript = "build";
  nativeBuildInputs = [ makeWrapper poppler-utils ];
  doCheck = true;
  checkPhase = ''
    runHook preCheck
    npm run check
    npm test
    runHook postCheck
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p "$out/share/cyberspace-budget/web" "$out/lib/cyberspace-budget" "$out/bin"
    cp -r dist-web/. "$out/share/cyberspace-budget/web/"
    cp -r dist/. "$out/lib/cyberspace-budget/"
    makeWrapper ${nodejs_22}/bin/node "$out/bin/cyberspace-budget-api" \
      --add-flags "$out/lib/cyberspace-budget/server-start.js" \
      --set BUDGET_PDFTOTEXT "${poppler-utils}/bin/pdftotext"
    runHook postInstall
  '';
  meta = {
    description = "Private append-only household budget application";
    platforms = lib.platforms.unix;
  };
}
