/**
 * Legacy endpoint: POST /functions/v1/chat
 *
 * Compatibility shim. Older clients still call this Supabase URL; it now
 * forwards to `https://api.afuchat.com/v1/ai/chat` so they keep getting chat
 * answers before they move to the new base URL.
 */

import { proxyToWorker } from "../_shared/worker-proxy.ts";

Deno.serve((req: Request) => proxyToWorker(req, "/chat"));
