{ lib, stdenvNoCC, fetchurl, glibc, stdenv, runtimeShell }:
let release = builtins.fromJSON (builtins.readFile ./release.json);
in stdenvNoCC.mkDerivation {
  pname = "omp";
  inherit (release) version;
  src = fetchurl {
    url = "https://github.com/can1357/oh-my-pi/releases/download/v${release.version}/omp-linux-arm64";
    inherit (release) hash;
  };
  dontUnpack = true;
  dontStrip = true; # The Bun executable carries an appended payload.
  dontPatchELF = true;
  installPhase = ''
    install -Dm755 "$src" "$out/libexec/omp"
    mkdir -p "$out/bin"
    printf '%s\n' '#!${runtimeShell}' "exec ${glibc}/lib/ld-linux-aarch64.so.1 --library-path ${lib.makeLibraryPath [ stdenv.cc.cc.lib ]} $out/libexec/omp \"\$@\"" > "$out/bin/omp"
    chmod +x "$out/bin/omp"
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    export HOME="$TMPDIR"
    "$out/bin/omp" --version | grep -F '${release.version}'
  '';
  meta = { mainProgram = "omp"; platforms = [ "aarch64-linux" ]; };
}