{
  description = "Cyberspace Budget application package";

  inputs.nixpkgs.url = "github:nixos/nixpkgs/release-26.05";

  outputs = { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      packages = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
          package = pkgs.callPackage ./default.nix { };
        in
        {
          default = package;
          cyberspace-budget = package;
        });
    };
}
