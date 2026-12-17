/**
 * Legacy endpoint: GET /functions/v1/models
 *
 * Compatibility shim. Forwards to `https://api.afuchat.com/v1/ai/models` so
 * legacy clients see the same model list and availability as the current API.
 */

import { proxyToWorker } from "../_shared/worker-proxy.ts";

Deno.serve((req: Request) => proxyToWorker(req, "/models"));
