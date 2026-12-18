/**
 * Legacy compatibility proxy.
 *
 * Older SDK and API consumers still call the Supabase Edge Function URLs
 * (`https://<project>.supabase.co/functions/v1/<function>`). Those functions
 * used to run their own AI providers with keys that are no longer valid, so a
 * call there answered with a provider error even though the API itself works.
 *
 * The AI-facing legacy functions now forward the incoming request to the same
 * Cloudflare Worker that serves `https://api.afuchat.com/v1/ai/*`, so a client
 * that has not updated its base URL still gets an answer. Request method, body,
 * query string, auth headers and streaming responses are preserved.
 */

export const WORKER_API_BASE = (
  Deno.env.get("ENGAGERA_WORKER_API_BASE") ?? "https://api.afuchat.com/v1/ai"
).replace(/\/+$/, "");

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-engagera-api-key, x-guest-session-id",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "retry-after",
};

const FORWARD_REQUEST_HEADERS = [
  "authorization",
  "apikey",
  "content-type",
  "accept",
  "x-client-info",
  "x-engagera-api-key",
  "x-guest-session-id",
];

const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "retry-after",
  "x-request-id",
  "x-accel-buffering",
];

const UPSTREAM_TIMEOUT_MS = 120_000;

function errorResponse(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

export async function proxyToWorker(req: Request, workerPath: string): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });

  const target = new URL(`${WORKER_API_BASE}${workerPath}`);
  new URL(req.url).searchParams.forEach((value, key) => target.searchParams.set(key, value));

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await req.arrayBuffer() : undefined;

  const controller = new AbortController();
  const abort = () => controller.abort();
  req.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, UPSTREAM_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body,
      signal: controller.signal,
    });
  } catch (error) {
    console.error("Engagera legacy proxy failed", target.pathname, String(error));
    return errorResponse("The Engagera API is temporarily unavailable. Please retry.", 502);
  } finally {
    clearTimeout(timer);
    req.signal.removeEventListener("abort", abort);
  }

  const responseHeaders = new Headers(CORS_HEADERS);
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  // Marks a response served through the legacy base URL, for clients and
  // support that need to tell it apart from the direct Worker response.
  responseHeaders.set("X-Engagera-Compat", "worker");

  if (upstream.status === 204 || upstream.status === 304) {
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
