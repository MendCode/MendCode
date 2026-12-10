{
  # MendCode from its signed release binaries. sources.json is written for each stable release by the release workflow
  # (scripts/packaging/generate.ts): the version, and the URL and SHA256 of each binary, read from the release's SHA256SUMS.
  description = "MendCode, the coding-agent terminal, from its release binaries";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      sources = builtins.fromJSON (builtins.readFile ./sources.json);
      systems = builtins.attrNames sources.binaries;
      forEachSystem = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forEachSystem (pkgs: rec {
        mendcode = pkgs.callPackage ./package.nix { inherit sources; };
        default = mendcode;
      });
      apps = forEachSystem (pkgs: rec {
        mendcode = { type = "app"; program = "${self.packages.${pkgs.system}.mendcode}/bin/mendcode"; };
        default = mendcode;
      });
      overlays.default = final: _prev: { mendcode = final.callPackage ./package.nix { inherit sources; }; };
    };
}
