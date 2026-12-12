{
  lib,
  rustPlatform,
}:
rustPlatform.buildRustPackage {
  pname = "mac-app-util";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [./Cargo.toml ./Cargo.lock ./src ./tests];
  };
  cargoLock.lockFile = ./Cargo.lock;

  meta = {
    description = "Synchronize launchers for linked macOS applications";
    mainProgram = "mac-app-util";
    platforms = lib.platforms.darwin;
  };
}
