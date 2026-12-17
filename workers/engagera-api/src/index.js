import {
  corsHeaders,
  handleAuthRoute,
  handleDataRoute,
  json,
  proxyInternalFunction,
} from "./platform.js";
import {
  handleChatRoute,
  handleModelsRoute,
  handleTranscribeRoute,
  handleToolsGenerateRoute,
} from "./chat.js";
import { handleSearchRoute } from "./search.js";

const LEGACY_EDGE_ROOTS = [
  ["/v1/admin", "admin"],
  ["/v1/reviewer", "reviewer"],
  ["/v1/dataset-export", "dataset-export"],
];

// Routes that are natively part of the AI namespace. Every other /v1/ai/*
// path is the matching /v1/* handler reached through the public API prefix.
const AI_NATIVE_ROUTES = new Set([
  "/v1/ai/chat",
  "/v1/ai/reply",
  "/v1/ai/lens",
  "/v1/ai/models",
  "/v1/ai/transcribe",
  "/v1/ai/stt",
  "/v1/ai/tools/generate",
  "/v1/ai/healthz",
]);

function edgeRoute(pathname, root, functionName) {
  if (pathname === root) return { functionName, suffix: "" };
  if (pathname.startsWith(`${root}/`)) {
    return { functionName, suffix: pathname.slice(root.length) };
  }
  return null;
}

function methodAllowed(request, pathname) {
  if (
    pathname === "/v1/ai/models" ||
    pathname === "/healthz" ||
    pathname === "/v1/healthz" ||
    pathname === "/v1/ai/healthz"
  ) {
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

    // Keep this Worker fenced to its assigned surface. The API hostname is
    // owned by other products outside /v1/ai/*, and the whole Engagera API
    // (auth, data and AI) is published under that one prefix.
    if (url.hostname === "api.afuchat.com" && !isAiPath) {
      return json(request, { error: "Not found" }, 404);
    }
    if (url.hostname === "engagera.afuchat.com" && isAiPath) {
      return json(request, { error: "Not found" }, 404);
    }

    // Public API base: https://api.afuchat.com/v1/ai/*. Native AI routes keep
    // their path; auth, data, search and legacy functions are the same
    // handlers served by stripping the /v1/ai prefix.
    const path = isAiPath && !AI_NATIVE_ROUTES.has(pathname)
      ? `/v1${pathname.slice("/v1/ai".length)}`
      : pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    if (!methodAllowed(request, path)) {
      return json(request, { error: "Method not allowed", worker: "engagera-api" }, 405);
    }
    if (path === "/healthz" || path === "/v1/healthz" || path === "/v1/ai/healthz") {
      return json(request, {
        status: "ok",
        worker: "engagera-api",
        version: "2",
        apiBase: "https://api.afuchat.com/v1/ai",
        backend: "Engagera API",
        dataPlane: "Supabase Auth and PostgREST (server-side)",
        nativeFreeAiRoutes: ["chat", "reply", "models", "image", "transcribe", "tools/generate"],
        providerConfiguredFeatures: ["vision", "speech-transcription"],
        unsupportedFreeAiFeatures: ["audio-synthesis", "video-generation"],
        remainingLegacyFunctions: ["admin", "reviewer", "dataset-export"],
      });
    }

    if (path.startsWith("/v1/auth/")) {
      return handleAuthRoute(request, env, path);
    }
    if (path === "/v1/ai/chat" || path === "/v1/ai/reply" || path === "/v1/ai/lens") {
      return handleChatRoute(request, env);
    }
    if (path === "/v1/ai/models") {
      return handleModelsRoute(request, env);
    }
    if (path === "/v1/ai/transcribe" || path === "/v1/ai/stt") {
      return handleTranscribeRoute(request, env);
    }
    if (
      path.startsWith("/v1/users/") ||
      path.startsWith("/v1/account/") ||
      path.startsWith("/v1/conversations") ||
      path.startsWith("/v1/memory") ||
      path.startsWith("/v1/documents") ||
      path.startsWith("/v1/developer/") ||
      path.startsWith("/v1/usage") ||
      path.startsWith("/v1/dashboard/")
    ) {
      return handleDataRoute(request, env, path, url);
    }

    if (path === "/v1/tools/generate" && request.method === "POST") {
      return handleToolsGenerateRoute(request, env);
    }
    if (path === "/v1/search" || path.startsWith("/v1/search/")) {
      return handleSearchRoute(request, env, url);
    }

    for (const [root, functionName] of LEGACY_EDGE_ROOTS) {
      const route = edgeRoute(path, root, functionName);
      if (route) {
        return proxyInternalFunction(request, env, route.functionName, route.suffix, url.search);
      }
    }

    return json(request, { error: "Not found", worker: "engagera-api" }, 404);
  },
};
