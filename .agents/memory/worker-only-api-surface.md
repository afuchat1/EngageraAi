---
name: Worker-only API surface
description: Every Engagera API route is served by the Cloudflare Worker; no Supabase Edge Function is in the request path.
---

`workers/engagera-api` serves the entire API on `https://api.afuchat.com/v1/ai/*`: auth, data (users, account, conversations, memory, documents, developer keys, usage, dashboard), search, AI, and — since the admin/reviewer/dataset-export port — admin, reviewer and dataset-export. `platform.js` no longer has a `proxyInternalFunction`; nothing forwards to `/functions/v1/*`.

**Why:** the API had to be one origin with Supabase used only server-side (Auth, PostgREST, Storage). Proxying legacy functions kept a second, JWT-gated dependency in the path (it answered anonymous calls with Supabase gateway errors instead of the Worker's own JSON).

**How to apply:** add new API behaviour as a native handler in the Worker (`src/admin.js` for admin tooling, `src/platform.js` for data, `src/chat.js` for AI). Admin routes gate on `requireAdminUser` (engagera_admins membership via the `engagera_is_admin` RPC). Deploy with `npx wrangler@4 deploy` from `workers/engagera-api` (`wrangler.toml` holds vars + the `AI` binding; secrets are set out of band and survive deploys). `supabase/functions/*` sources remain in the repo but are not in any request path.
