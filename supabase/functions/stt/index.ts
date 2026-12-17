/**
 * Legacy endpoint: POST /functions/v1/stt
 *
 * Compatibility shim. Forwards raw audio to
 * `https://api.afuchat.com/v1/ai/transcribe` so legacy clients keep getting
 * transcripts from the configured free transcription provider.
 */

import { proxyToWorker } from "../_shared/worker-proxy.ts";

Deno.serve((req: Request) => proxyToWorker(req, "/transcribe"));
