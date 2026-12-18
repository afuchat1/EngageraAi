/**
 * Legacy endpoint: POST /functions/v1/pollinations
 *
 * Compatibility shim. The request body (`type: text | image | models`) maps
 * onto `https://api.afuchat.com/v1/ai/tools/generate`, so legacy clients keep
 * getting text, image and model-list answers. Audio and video synthesis are not
 * offered by any configured free provider and answer with a clear 501.
 */

import { proxyToWorker } from "../_shared/worker-proxy.ts";

Deno.serve((req: Request) => proxyToWorker(req, "/tools/generate"));
