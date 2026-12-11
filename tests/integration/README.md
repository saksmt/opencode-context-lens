# Integration smoke harness

Verifies that the built plugin loads inside a real OpenCode v2 host and that
the host's captures reach an in-memory context-lens mock.

## Commands

The integration shell provides the pinned OpenCode v2 binary alongside Bun,
Node, and Biome:

```bash
nix develop .#integration --command bun run build
nix develop .#integration --command bun run test:integration
```

The mock server test needs only Bun, so it runs in the default shell (which
deliberately ships no `opencode` binary):

```bash
nix develop --command bun test tests/integration/mock-context-lens.test.ts
```

## Model requirement

`opencode run` needs a reachable free `opencode/*` model. The harness picks
the first `opencode/` line reported by `opencode models`; without one there is
nothing to prompt. Both commands run with `--standalone`, so the harness boots
a private server on an ephemeral port instead of depending on (or disturbing)
a background service.

## Skip behavior

The harness exits 0 with a printed `skipped:` reason when no `opencode/*`
model is listed, when `opencode models` or `opencode run` fails for network or
authentication reasons, or when the prompt exceeds its bounded timeout.
Exit code 1 is reserved for real assertion or build failures: the plugin not
loading, no capture reaching the mock within the bounded wait, or a capture
whose `source`/`sessionId` violates the contract (including leaked `:title`
session ids).

## node_modules hash override

The pinned OpenCode release ships a `nix/hashes.json` entry for its
node_modules fixed-output derivation that does not match what `bun install`
produces from the tag, so `flake.nix` rebuilds that derivation with the hash
the sources actually produce. If a future pin fails with a fixed-output
`hash mismatch` that reports `got: sha256-...`, copy that `got` hash into the
`hash` argument in `flake.nix` and rebuild.
