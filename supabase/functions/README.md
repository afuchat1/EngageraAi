# Legacy Edge Functions

These Supabase Edge Functions are the **old public API surface**. New clients
call `https://api.afuchat.com/v1/ai/*`; older SDK builds and third-party
developers still call
`https://<project>.supabase.co/functions/v1/<function>`.

The AI-facing functions no longer run their own providers. They forward the
incoming request (method, body, query string, auth headers, streaming) to the
Cloudflare Worker that serves the current API, so an old base URL keeps getting
real answers:

| Legacy URL              | Forwards to                      |
| ----------------------- | -------------------------------- |
| `POST /chat`            | `POST /v1/ai/chat`               |
| `GET /models`           | `GET /v1/ai/models`              |
| `POST /stt`             | `POST /v1/ai/transcribe`         |
| `POST /pollinations`    | `POST /v1/ai/tools/generate`     |

The shared proxy lives in `_shared/worker-proxy.ts`. It targets
`https://api.afuchat.com/v1/ai` by default; set the `ENGAGERA_WORKER_API_BASE`
function secret to point it elsewhere. Proxied responses carry
`X-Engagera-Compat: worker`.

The remaining functions (`conversations`, `memory`, `usage`, `settings`,
`api-keys`, `rag`, `search`, `dashboard`, `admin`, `reviewer`,
`dataset-export`, `send-reset-email`, `elevenlabs-tts`) talk to Supabase or
their own service directly and were not affected by the provider migration, so
they still run natively.

Deploy a changed function with:

```sh
supabase functions deploy chat --project-ref <project-ref>
```
