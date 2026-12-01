import {
  corsHeaders,
  handleAuthRoute,
  handleDataRoute,
  json,
  proxyInternalFunction,
} from "./platform.js";
import { handleSearchRoute } from "./search.js";

const AI_FUNCTIONS = {
  "/v1/ai/chat": "chat",
  "/v1/ai/reply": "chat",
  "/v1/ai/models": "models",
  "/v1/ai/transcribe": "stt",
  "/v1/ai/stt": "stt",
  "/v1/ai/lens": "chat",
};

const LEGACY_EDGE_ROOTS = [
  ["/v1/admin", "admin"],
  ["/v1/reviewer", "reviewer"],
  ["/v1/dataset-export", "dataset-export"],
];

function edgeRoute(pathname, root, functionName) {
  if (pathname === root) return { functionName, suffix: "" };
  if (pathname.startsWith(`${root}/`)) {
    return { functionName, suffix: pathname.slice(root.length) };
  }
  return null;
}

function methodAllowed(request, pathname) {
  if (pathname === "/v1/ai/models" || pathname === "/healthz" || pathname === "/v1/healthz") {
    return request.method === "GET" || request.method === "HEAD";
  }
  if (pathname.startsWith("/v1/auth/")) {
    return ["GET", "POST", "PATCH"].includes(request.method);
  }
  if (pathname.startsWith("/v1/")) {
    return ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method);
  }
  return false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const isAiPath = pathname.startsWith("/v1/ai/");

    // Keep this Worker fenced to its assigned surfaces. The API hostname is
    // owned by other products outside /v1/ai/*; non-AI Engagera endpoints are
    // only served from the Engagera product hostname.
    if (url.hostname === "api.afuchat.com" && !isAiPath) {
      return json(request, { error: "Not found" }, 404);
    }
    if (url.hostname === "engagera.afuchat.com" && isAiPath) {
      return json(request, { error: "Not found" }, 404);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    if (!methodAllowed(request, pathname)) {
      return json(request, { error: "Method not allowed", worker: "engagera-api" }, 405);
    }
    if (pathname === "/healthz" || pathname === "/v1/healthz" || pathname === "/v1/ai/healthz") {
      return json(request, {
        status: "ok",
        worker: "engagera-api",
        version: "2",
        backend: "Engagera API",
        dataPlane: "Supabase Auth and PostgREST (server-side)",
        remainingLegacyFunctions: ["chat", "models", "stt", "admin", "reviewer", "dataset-export", "pollinations"],
      });
    }

    if (pathname.startsWith("/v1/auth/")) {
      return handleAuthRoute(request, env, pathname);
    }
    if (
      pathname.startsWith("/v1/users/") ||
      pathname.startsWith("/v1/account/") ||
      pathname.startsWith("/v1/conversations") ||
      pathname.startsWith("/v1/memory") ||
      pathname.startsWith("/v1/documents") ||
      pathname.startsWith("/v1/developer/") ||
      pathname.startsWith("/v1/usage") ||
      pathname.startsWith("/v1/dashboard/")
    ) {
      return handleDataRoute(request, env, pathname, url);
    }

    const aiFunction = AI_FUNCTIONS[pathname];
    if (aiFunction) {
      if (aiFunction === "models" && request.method === "GET") {
        return proxyInternalFunction(request, env, aiFunction, "", url.search);
      }
      if (request.method !== "POST") {
        return json(request, { error: "Method not allowed" }, 405);
      }
      return proxyInternalFunction(request, env, aiFunction, "", url.search);
    }

    if (pathname === "/v1/tools/generate" && request.method === "POST") {
      return proxyInternalFunction(request, env, "pollinations", "", url.search);
    }
    if (pathname === "/v1/search" || pathname.startsWith("/v1/search/")) {
      return handleSearchRoute(request, env, url);
    }

    for (const [root, functionName] of LEGACY_EDGE_ROOTS) {
      const route = edgeRoute(pathname, root, functionName);
      if (route) {
        return proxyInternalFunction(request, env, route.functionName, route.suffix, url.search);
      }
    }

    return json(request, { error: "Not found", worker: "engagera-api" }, 404);
  },
};
