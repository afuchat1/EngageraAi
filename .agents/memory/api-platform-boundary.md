---
name: API and platform product boundary
description: Developer API authentication and context isolation rules.
---

Developer API requests authenticate with Engagera API keys and must be accepted by the edge function without Supabase JWT verification. API-key requests are not platform-user sessions: they must not load or write platform memories, settings, documents, agent state, or platform conversation history.

**Why:** Supabase gateway JWT verification caused valid API-key-only requests to fail before Engagera authentication, and using an API key's linked owner as a platform user mixed API and platform context.

**How to apply:** Keep API-key identity only for API usage/rate accounting. Accept developer system instructions and explicitly supplied dataset context from the developer request/environment, while keeping platform JWT memory features on the platform path only. Enforced in `src/platform.js`: `authForData` takes `allowApiKey`, and `handleDataRoute` passes it only for `usage` and `developer` (`API_KEY_DATA_ROUTES`). `memory`, `documents`, `conversations`, `account/*` and `dashboard/*` answer an API key with `403 platform_session_required` before any table is queried. API-key chat stays stateless: no conversation row, no message rows, no memory/settings/document context, and no `conversationId` in the reply.

**Sources are fetched, not listed:** `loadSearchContext` in `src/chat.js` exposes only pages whose content this request actually fetched and read. An engine hit whose page could not be read is dropped, and when nothing was read the prompt says no live results came back instead of showing a related listing.