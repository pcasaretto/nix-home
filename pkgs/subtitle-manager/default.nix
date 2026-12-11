{
  lib,
  rustPlatform,
  pkg-config,
  makeWrapper,
  sqlite,
  libarchive,
  ffmpeg,
}:
rustPlatform.buildRustPackage {
  pname = "subtitle-manager";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [./Cargo.toml ./Cargo.lock ./src ./tests];
  };
  cargoLock.lockFile = ./Cargo.lock;
  nativeBuildInputs = [pkg-config makeWrapper];
  buildInputs = [sqlite libarchive];
  nativeCheckInputs = [ffmpeg];
  cargoTestFlags = ["--locked"];
  postFixup = ''
    wrapProgram "$out/bin/subs-worker" --prefix PATH : ${lib.makeBinPath [ffmpeg]}
  '';
  meta = {
    description = "Trigger-driven Sonarr and Radarr subtitle manager";
    platforms = lib.platforms.linux;
    mainProgram = "subs";
  };
}
