# Engagera

Engagera is a black-and-white AI chat product: a web app (`artifacts/engagera`), a pitch deck (`artifacts/engagera-pitch-deck`), and a native Android-first mobile app (`artifacts/mobile`). Web, mobile, and SDK clients use Engagera-branded API endpoints. Cloudflare Worker source is in `workers/engagera-api`; Supabase remains internal auth and database infrastructure.

## Run & Operate

- `pnpm --filter @workspace/engagera run dev` — run the web app
- `pnpm --filter @workspace/mobile run dev` — run the Expo mobile app
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages

## SDK release (`lib/sdk`, `@afuchat1/engagera`)

- `pnpm --filter @afuchat1/engagera run build` — emits ESM (`dist/`) and CommonJS (`dist/cjs/`, marked `"type": "commonjs"`); `dist/` is gitignored and built again by `prepublishOnly`.
- `pnpm --filter @afuchat1/engagera run typecheck`
- From `lib/sdk`, `npm pack --dry-run` and `npm publish --dry-run` show the exact tarball (56 files, public access, `latest` tag).
- `npm publish` needs an npm token allowed to publish the `@afuchat1` scope; `publishConfig` already sets public access and the registry.
- Bump `package.json` and add a `CHANGELOG.md` entry by hand; keep the two in step.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Web: React + Vite, black/white theme (`artifacts/engagera/src/index.css`)
- Mobile: Expo SDK 55, expo-router, React Native 0.83 (Android-first; also runs on iOS/web)
- Backend: Cloudflare Worker (`workers/engagera-api`) with Supabase Auth and PostgREST access behind it; Supabase Edge Functions are being retired from the public request path
- API contract/codegen: `lib/api-spec` and `@workspace/api-client-react`

## Where things live

- `artifacts/engagera` — web app (marketing + chat UI)
- `artifacts/engagera-pitch-deck` — slides artifact
- `artifacts/mobile` — Expo app: Chat tab + Lab (research) tab, guest mode (5 free messages) mirroring the web app's guest limit, sign-in/sign-up as a bottom sheet
- `workers/engagera-api/src` — branded Worker API, auth/data handlers, CORS, and Engagera search routes
- `supabase/functions/*` — legacy implementation sources during the incremental Worker migration; do not treat them as the public API contract

## Architecture decisions

- Mobile app is a fully independent codebase from the web app (no shared imports) but mirrors its black/white visual identity and guest-session/auth patterns natively.
- Both clients use the same Engagera route contract. Authentication tokens and guest-session IDs are sent to the Worker; Supabase service credentials must remain Worker-only.
- Mobile's "Lab" tab is a standalone search engine (`SearchEngine.tsx`), not the chat model — it uses the Engagera search endpoint, which aggregates public search sources without a client-side provider key.
- The live Cloudflare route currently includes `api.afuchat.com/v1/ai/*`. Scoped auth/data Worker routes are approved for Engagera only; do not alter `api.afuchat.com/*`, other product routes, DNS, or publish changes without separate approval.
- Inference must use the Worker’s fixed allowlist of genuinely free providers only. If a free provider is unavailable or rate-limited, return a clear error; never fall back to a paid provider or accept arbitrary provider URLs.
- Vision and transcription are available only when a qualifying free provider is configured in the Worker; image generation uses the keyless free route. Do not advertise unavailable capabilities. Speech synthesis and video generation remain unsupported.

## Product

- Web: full Engagera product (chat, docs, admin, etc. — see `artifacts/engagera`).
- Mobile: minimal, Android-first native companion — one Chat tab (text + image chat, streaming, guest quota) and one Lab tab (deeper research mode with cited sources). No dev tools or admin screens by design.

## User preferences

- Never create an Express/local API server. Engagera's backend is the Cloudflare Worker; keep Supabase credentials and privileged database access server-side.


- Mobile app must stay Android-first/minimal: no local API servers, no client-side provider keys, no background execution, no permissions beyond what's used (photo library only — no camera).
- Any chat-UI/feature change made to the web app (`artifacts/engagera`) must also be ported to the mobile app (`artifacts/mobile`) in the same pass — the user expects both clients to stay in parity, not just web.

## Gotchas

- Replit's built-in Expo publish flow (EAS via Expo Launch) only supports iOS App Store submission, not Google Play — keep this in mind since the mobile app's target platform is Android.
- The `search` edge function scrapes DuckDuckGo/Bing/YouTube HTML pages directly (no API key, no official API) — these are unofficial endpoints that can change layout without notice; each fetch has a timeout and fails soft to an empty array rather than throwing.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
