# opencode-context-lens

An OpenCode v2 plugin that observes model HTTP calls and posts capture-format
records to context-lens `POST /api/ingest`. The plugin reads OpenCode's own
`http.request` and `http.response` events; it runs no proxy and redirects no
provider traffic.

## Requirements

- A reachable context-lens server exposing the ingest endpoint.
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

| Option      | Type                                  | Default                            | Effect |
| ----------- | ------------------------------------- | ---------------------------------- | ------ |
| `enabled`   | boolean                               | `false`                           | Turns capture on. An invalid value disables capture and produces one warning. |
| `url`       | absolute `http(s)` URL               | `http://localhost:4041/api/ingest` | Ingest endpoint. |
| `healthUrl` | absolute `http(s)` URL               | derived from `url`                | Overrides the health endpoint. |
| `privacy`   | `none`, `strip-auth`, `context-lens-redact` | `strip-auth`               | Controls header and URL sanitization. |

Without `healthUrl`, the plugin derives it from `url`: a trailing
`/api/ingest` becomes `/health` on the same base path, and any other path gets
`/health` on the same origin with query and fragment dropped.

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

## Limitations

- WebSocket traffic is not captured.
- Non-SSE streams are captured raw but not parsed for token usage.
- No historical backfill; captures start when the plugin loads.
- No body size cap; bodies are captured in full.
- No ingest authentication and no fan-out; the plugin posts to one URL without
  sending credentials of its own.

## Duplicate capture

Do not run this plugin and the context-lens MITM proxy over the same traffic.
The proxy records the same model calls at the network layer, so context-lens
would store each call twice with different session identity.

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
