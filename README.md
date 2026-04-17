# custom-ua

A tiny User-Agent spoofing relay built with [Hono](https://hono.dev) for Cloudflare Workers. Point any HTTP client at this Worker, and it forwards the request to the upstream host with the `User-Agent` replaced by whatever you store in a secret.

Useful when you need to talk to an API (`api.openai.com`, `api.anthropic.com`, etc.) from an environment that exposes an identifying UA you'd rather not leak.

## Features

- Per-host UA override via secrets (`CUSTOM_UA_API_OPENAI_COM`) with a global fallback (`CUSTOM_UA`).
- Optional Bearer / header token (`ACCESS_TOKEN`) to keep the relay private.
- Optional host whitelist (`ALLOWED_HOSTS`) to limit what the relay will proxy.
- Strips Cloudflare / `x-forwarded-*` headers so the upstream doesn't see relay metadata.
- Streams request and response bodies, so it works with SSE / streaming APIs.

## How it works

```
client ──▶  https://<worker>/<target-host>/<path>  ──▶  https://<target-host>/<path>
                    │
                    └── User-Agent replaced with CUSTOM_UA_<HOST> or CUSTOM_UA
```

Two URL forms are accepted:

| Form | Example |
| --- | --- |
| host + path | `/api.openai.com/v1/chat/completions` |
| full URL | `/https://api.openai.com/v1/chat/completions` |

## Deploy to Cloudflare Workers

### 1. Install dependencies

```bash
npm install
```

You need a Cloudflare account and `wrangler` logged in:

```bash
npx wrangler login
```

### 2. Configure secrets

Set a default UA that applies to every forwarded request:

```bash
npx wrangler secret put CUSTOM_UA
# paste e.g.  Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ...
```

Optionally set a per-host override. The key is `CUSTOM_UA_` + host with non-alphanumerics replaced by `_`, uppercased:

| Host | Secret key |
| --- | --- |
| `api.openai.com` | `CUSTOM_UA_API_OPENAI_COM` |
| `api.anthropic.com` | `CUSTOM_UA_API_ANTHROPIC_COM` |

```bash
npx wrangler secret put CUSTOM_UA_API_OPENAI_COM
```

Optional extras:

```bash
# Lock the relay down so only you can use it
npx wrangler secret put ACCESS_TOKEN

# Limit which hosts can be proxied (comma-separated). Set as a plain var, not a secret.
npx wrangler deploy --var ALLOWED_HOSTS:"api.openai.com,api.anthropic.com"
```

You can also put `ALLOWED_HOSTS` under `[vars]` in `wrangler.toml` if you prefer.

### 3. Deploy

```bash
npx wrangler deploy
```

Wrangler prints the deployed URL, typically `https://custom-ua.<your-subdomain>.workers.dev`.

### 4. Local dev

```bash
# .dev.vars is loaded automatically by wrangler dev
cat > .dev.vars <<'EOF'
CUSTOM_UA=MyLocalUA/1.0
CUSTOM_UA_API_OPENAI_COM=MyOpenAIUA/1.0
ACCESS_TOKEN=dev-token
EOF

npx wrangler dev
```

## Usage

### OpenAI

```bash
curl https://<worker>.workers.dev/api.openai.com/v1/chat/completions \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}]}'
```

Point the official SDK at the relay via `baseURL`:

```ts
import OpenAI from 'openai'

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL: 'https://<worker>.workers.dev/api.openai.com/v1',
})
```

### Anthropic

```ts
import Anthropic from '@anthropic-ai/sdk'

const client = new Anthropic({
  baseURL: 'https://<worker>.workers.dev/api.anthropic.com',
})
```

### With `ACCESS_TOKEN`

Either header works:

```bash
curl https://<worker>.workers.dev/api.openai.com/v1/models \
  -H "x-relay-token: $RELAY_TOKEN" \
  -H "Authorization: Bearer $OPENAI_API_KEY"
```

If you want a single header to carry both the relay token and the upstream key, put the relay token in `x-relay-token` and keep `Authorization` for the upstream. The relay strips `x-relay-token` before forwarding.

## Configuration reference

| Name | Kind | Purpose |
| --- | --- | --- |
| `CUSTOM_UA` | secret | Default `User-Agent` applied to every forwarded request. |
| `CUSTOM_UA_<HOST>` | secret | Per-host override. `<HOST>` is the upstream hostname with non-alphanumerics replaced by `_`, uppercased. |
| `ACCESS_TOKEN` | secret | If set, incoming requests must send it via `x-relay-token` or `Authorization: Bearer`. |
| `ALLOWED_HOSTS` | var | Optional comma-separated whitelist of upstream hosts. Empty means no restriction. |

If no UA secret matches, the relay falls back to the client's original `User-Agent`.

## Notes & caveats

- The relay sets `redirect: 'manual'`, so 3xx responses are returned as-is. Most API clients already handle this correctly.
- `content-encoding`, `content-length`, and `transfer-encoding` are stripped from the upstream response because Workers re-encodes the body.
- This is a pass-through proxy. It does **not** rewrite cookies, CORS, or hostnames in response bodies. Don't point a browser at it as a general-purpose web proxy.
- Deploy it on a domain you control if you care about hiding that it's a `*.workers.dev` hop — upstreams can still see the originating IP range.

## License

MIT
