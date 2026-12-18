---
name: Private reasoning and crawl contract
description: Rules for keeping Engagera reasoning private while exposing AfuBot progress consistently.
---

Engagera runs a private accuracy/reasoning pass before every final text answer, including answers produced after agent tools. The pass, provider details, routing, prompts, and infrastructure are never streamed or returned to callers.

**Why:** Agent-mode answers previously had a separate post-tool path that could bypass the private pass, creating inconsistent accuracy and privacy behavior.

**How to apply:** Keep AfuBot crawl progress as user-safe status events (fetching, reading, preparing) and source metadata. Keep live browsing explicitly enabled by the caller, and never use crawl/status events to expose backend implementation details.

**Public API contract:** Engagera is the only identity a caller may see. Model catalogue and tool responses list Engagera model ids only (never a vendor, provider or upstream model id); errors use neutral codes (`capacity_exceeded`, `service_unavailable`, `model_unavailable`, `rate_limit_exceeded`, `invalid_request`) and Engagera-worded messages; `/v1/ai/healthz` reports liveness only; no `X-Engagera-Worker` header; tools text responses are rebuilt so upstream chunk metadata never passes through. Short identity questions are answered by the Worker without a provider call, and a model's own vendor self-identification is scrubbed from final and streamed text — while factual sentences about third parties are left intact. Guest and user chat requests have a per-isolate rate limit so a client cannot spend the free capacity; API keys keep the database-backed limit.