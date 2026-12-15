# opencode-context-lens

[![build](https://github.com/saksmt/opencode-context-lens/workflows/build/badge.svg)](https://github.com/saksmt/opencode-context-lens/actions?query=workflow%3Abuild+branch%3Amaster) [![npm](https://img.shields.io/npm/v/opencode-context-lens)](https://www.npmjs.com/package/opencode-context-lens)

An OpenCode v2 plugin that observes model HTTP calls and posts capture-format
records to [context-lens](https://github.com/larsderidder/context-lens) `POST /api/ingest`.
The plugin reads OpenCode's own `http.request` and `http.response` events;
it runs no proxy and redirects no
provider traffic.

## Requirements

- A reachable [context-lens](https://github.com/larsderidder/context-lens) server exposing the ingest endpoint.
- An OpenCode v2 host. OpenCode v1 is not supported; its plugin API is
  incompatible with this package.

## Configuration

Add one entry to the `plugins` array in your OpenCode config:

```json
{
  "plugins": [
    {
      "package": "opencode-context-lens",
      "options": {
        "enabled": true,
        "url": "{env:CONTEXT_LENS_INGEST_URL}",
        "privacy": "strip-auth"
      }
    }
  ]
}
```

OpenCode performs `{env:VARIABLE}` substitution inside the config strings
before the plugin receives its options. The plugin reads `context.options` and
has no environment fallback of its own.

Note that url is **ingest** url, not base path, so `http://localhost:4041/api/ingest`, not `http://localhost:4041`

| Option      | Type                                  | Default                            | Effect |
| ----------- | ------------------------------------- | ---------------------------------- | ------ |
| `enabled`   | boolean                               | `false`                           | Turns capture on. An invalid value disables capture and produces one warning. |
| `url`       | absolute `http(s)` URL               | `http://localhost:4041/api/ingest` | Ingest endpoint. |
| `healthUrl` | absolute `http(s)` URL               | derived from `url`                | Overrides the health endpoint. |
| `privacy`   | `none`, `strip-auth`, `context-lens-redact` | `strip-auth`               | Controls header and URL sanitization. |

Without `healthUrl`, the plugin derives it from `url`: a trailing
`/api/ingest` becomes `/health` on the same base path, and any other path gets
`/health` on the same origin with query and fragment dropped.

### Nix

When the flake is one of your inputs, reference the built package instead of
the npm name (`system` is your Nix system):

```nix
{
  plugins = [
    {
      package = "${flake-inputs.opencode-context-lens.packages.${system}.default}";
      options = {
        enabled = true;
        url = "{env:CONTEXT_LENS_INGEST_URL}";
        privacy = "strip-auth";
      };
    }
  ];
}
```

Nix serializes the package to its store path, which OpenCode loads as a local
plugin directory, and `options` are passed through unchanged. See the Nix
section below for building the package and applying the overlay.

## Health behavior

With capture enabled, the plugin makes one health check at plugin load, bounded
at 2 seconds. A failed check disables capture until reload: no further health
checks run in that process, and one warning names the health URL and the reason.
Invalid option values disable capture the same way, with one warning.

There is no runtime health probe and no new-session re-check. Every ingest
attempt has a 5-second timeout. The plugin retries once, and only on transport
failure, timeout, `429`, or `5xx`.
When both attempts fail, the plugin disables that OpenCode session only, emits
one warning, and leaves other sessions capturing. A session that starts later
tries normally; if its ingest fails, the plugin disables it too. Other `4xx`
and `3xx` responses fail without a retry.

Warnings reach an attached TUI as toasts and always leave one server log line.

## Session mapping

Each request kind lands in its own context-lens conversation:

| Request kind | context-lens session id    |
| ------------ | -------------------------- |
| `primary`    | the OpenCode session id    |
| `compaction` | `<sessionID>:compaction`  |
| `generate`   | `<sessionID>:generate`    |

The plugin ignores `title` requests, and every record carries
`source: "opencode"`.

## Privacy

| Mode                    | Behavior |
| ----------------------- | -------- |
| `strip-auth` (default) | Drops the `authorization`, `proxy-authorization`, `x-api-key`, `api-key`, `x-goog-api-key`, `cookie`, and `set-cookie` headers; drops the `key`, `api_key`, `api-key`, `apikey`, and `access_token` query parameters from the target URL; clears userinfo and fragment. |
| `none`                 | Sends headers and URLs unchanged. |
| `context-lens-redact`  | Reserved. The plugin warns once and falls back to `strip-auth`. |

Capture includes full request and response bodies; bodies are not redacted.
Providers that place credentials in bodies will have them recorded.

## Encoded bodies

Request and response bodies are decoded from `gzip`, `zstd`, `deflate`, or
`br` before analysis. Encoding names match case-insensitively, a multi-valued
`content-encoding` header is decoded in reverse order, and
`transfer-encoding` is ignored.

A body that is already plain text is kept before decoding, so an
already-decoded response with a stale `content-encoding` header is not
decoded twice and does not warn.

Request decoding produces the parsed JSON body; a request decode failure
leaves `requestBody` `null` while the capture is still sent. Response
decoding happens before the streaming check, and a response decode failure
keeps the best available text.

`requestBytes` and `responseBytes` are the hook-visible bytes before
decoding: wire bytes when the host exposes encoded bytes, decoded bytes when
the host already decompressed the response. Captured `content-encoding` and
`content-length` headers remain as observed and describe the wire body, not
the decoded text.

The first decode failure in an OpenCode session that is not already disabled
emits one warning: a toast titled `context-lens` when a TUI is attached, and
always one server log line. It names the encoding, body side, and request
host, then disables capture for that session only. The message contains no
body or credential content.

The decoder has an expansion guard for decompression bombs; captured bodies
still have no user-facing size cap.

Decoding fixes the plugin's payload, not context-lens's model catalog. A
model id missing from the catalog displays correctly but cost and
model-specific limits still fall back, which the limitations list records.

## Limitations

- WebSocket traffic is not captured.
- Non-SSE streams are captured raw but not parsed for token usage.
- No historical backfill; captures start when the plugin loads.
- No body size cap; bodies are captured in full.
- A model id missing from context-lens's model catalog displays correctly,
  but cost and model-specific limits fall back.
- No ingest authentication and no fan-out; the plugin posts to one URL without
  sending credentials of its own.

## Duplicate capture

Do not run this plugin and the context-lens MITM proxy over the same traffic.
The proxy records the same model calls at the network layer, so context-lens
would store each call twice with different session identity.

## Nix

The flake ships the plugin as a package and a default overlay, so Nix users
can consume it from the store instead of OpenCode's npm installer. The package
is always consumed as a local path; installing it by bare npm package name
through OpenCode's npm installer is a different mechanism and is not covered
here. There is no OpenCode NixOS/home-manager module.

### Build the package

```bash
nix build .#opencode-context-lens
```

Inspect the store path with `ls -lL ./result`, or build without a `./result`
link using `nix build --no-link --print-out-paths .#opencode-context-lens`.
`bun.lock` ships as build provenance only; it is inert at runtime. The
runtime closure contains just this package and relies on the OpenCode v2 host
runtime — no Node.js or Bun runtime dependency is added.

### Apply the overlay

Add the flake as an input, then apply `overlays.default` through
`nixpkgs.overlays` in your NixOS or home-manager configuration:

```nix
{
  nixpkgs.overlays = [ inputs.opencode-context-lens.overlays.default ];
}
```

The overlay adds `opencode-context-lens` to the consumer's own package set as
`pkgs.opencode-context-lens`, built from that set's stdenv, system, and Bun.

### Write the generated plugin entry

With the overlay applied, generate the OpenCode plugin entry from
`pkgs.opencode-context-lens`:

```nix
{
  plugins = [
    {
      package = pkgs.opencode-context-lens;
      options = {
        enabled = true;
        url = "{env:CONTEXT_LENS_INGEST_URL}";
        privacy = "strip-auth";
      };
    }
  ];
}
```

`options` are passed through unchanged. Nix serializes the package to its
store path, and OpenCode treats that store path as a local plugin directory.

### Dependency hash

`bunDepsHash` is an overridable package argument whose default matches the
flake's pinned Bun. When `bun.lock` or the pinned Bun version changes,
maintainers refresh the default in `nix/package.nix` from the fixed-output
hash mismatch Nix reports. Consumers whose nixpkgs Bun differs from the
flake's pinned Bun override `bunDepsHash` on the package with the mismatch
hash:

```nix
pkgs.opencode-context-lens.override {
  bunDepsHash = "sha256-...";
}
```

## Development

The default dev shell provides Bun, Node, and Biome. It ships no `opencode`
binary; use the integration shell for work that needs a live OpenCode process.

```bash
# Install dependencies
nix develop --command bun install

# Build — writes dist/server.js, dist/tui.js, and dist/rpc.js
nix develop --command bun run build

# Typecheck
nix develop --command bun run typecheck

# Lint
nix develop --command bun run lint

# Test
nix develop --command bun test
```
