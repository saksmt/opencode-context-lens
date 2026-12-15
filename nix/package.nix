let
  # Fixed-output hash of the node_modules tree that the locked production
  # install with omitted peers produces for the flake's pinned Bun. Refresh it
  # when bun.lock or that Bun changes; consumers whose Bun differs override the
  # bunDepsHash argument instead.
  defaultBunDepsHash = "sha256-RRy719E15jOymP053OqWl7CeAZ4h+JL/qJ8z2fuTgYs=";
in
{
  lib,
  stdenv,
  bun,
  src,
  version,
  bunDepsHash ? defaultBunDepsHash,
}:

let
  bunDeps = stdenv.mkDerivation {
    name = "opencode-context-lens-bun-deps";
    inherit src;

    nativeBuildInputs = [ bun ];

    dontConfigure = true;
    dontFixup = true;

    outputHashMode = "recursive";
    outputHash = bunDepsHash;

    buildPhase = ''
      runHook preBuild

      export HOME="$TMPDIR/home"
      export BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-install-cache"
      mkdir -p "$HOME" "$BUN_INSTALL_CACHE_DIR"

      bun install --frozen-lockfile --production --omit=peer --ignore-scripts --backend=copyfile

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p "$out"
      mv node_modules "$out/node_modules"

      runHook postInstall
    '';
  };
in
stdenv.mkDerivation {
  pname = "opencode-context-lens";
  inherit version src;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;
  dontFixup = true;
  doCheck = false;

  buildPhase = ''
    runHook preBuild

    # A copy rather than a store symlink: Bun annotates bundled modules with
    # their real paths, and a symlinked tree would embed the fixed-output
    # store path in dist/, pulling the dependencies into the runtime closure.
    cp -r ${bunDeps}/node_modules node_modules

    export HOME="$TMPDIR"
    bun run --no-install build

    # The repository manifest carries the SET_FROM_GIT_TAG placeholder and it
    # appears nowhere else, so a literal sed substitution rewrites only the
    # version field.
    grep -q 'SET_FROM_GIT_TAG' package.json
    sed -i "s/SET_FROM_GIT_TAG/${version}/g" package.json

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    install -Dm0644 package.json "$out/package.json"
    install -Dm0644 bun.lock "$out/bun.lock"
    install -Dm0644 dist/server.js "$out/dist/server.js"
    install -Dm0644 dist/tui.js "$out/dist/tui.js"
    install -Dm0644 dist/rpc.js "$out/dist/rpc.js"

    runHook postInstall
  '';

  meta = {
    description = "Opencode v2 plugin for larsderidder/context-lens integration";
    license = lib.licenses.mit;
    homepage = "https://github.com/saksmt/opencode-context-lens";
  };
}
