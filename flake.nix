{
  description = "opencode-context-lens dev shell";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    # v2 only: v1's plugin API is incompatible with this plugin.
    opencode.url = "github:anomalyco/opencode/v2.5.1";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      opencode,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        shellTools = with pkgs; [
          bun
          nodejs_22
          biome
        ];
        # The pinned release ships a stale fixed-output hash for its
        # node_modules derivation; rebuild it with the hash the sources
        # actually produce.
        opencodePackage = pkgs.callPackage "${opencode}/nix/opencode.nix" {
          node_modules = pkgs.callPackage "${opencode}/nix/node_modules.nix" {
            rev = opencode.shortRev or "dirty";
            hash = "sha256-DnYqeOBQPbAoC2X6xAHTzvKLSrX3ns3y6Asi9fpJAu8=";
          };
        };
        shellHook = ''
          export BIOME_BINARY=${pkgs.biome}/bin/biome

          mkdir -p .pkgs &>/dev/null
          rm -f .pkgs/{biome,bun,node} &>/dev/null
          ln -s ${pkgs.biome} .pkgs/biome
          ln -s ${pkgs.bun} .pkgs/bun
          ln -s ${pkgs.nodejs_22} .pkgs/node
        '';
      in
      {
        devShells.default = pkgs.mkShell {
          buildInputs = shellTools;
          inherit shellHook;
        };

        # Adds the pinned OpenCode v2 binary; the default shell deliberately
        # stays free of it so tests never assume a live host process.
        devShells.integration = pkgs.mkShell {
          buildInputs = shellTools ++ [ opencodePackage ];
          inherit shellHook;
        };
      }
    );
}
