import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";

const env = {
  SUPABASE_URL: "https://project.invalid",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
};
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function response(body, status = 200, headers = {}) {
  const nullBody = status === 204 || status === 205 || status === 304;
  return new Response(nullBody ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// Every admin/reviewer/dataset-export surface must be served by the Worker
// itself: Supabase is only reached for Auth, PostgREST and Storage.
function assertNoEdgeFunctionCalls(urls) {
  const offenders = urls.filter((url) => url.pathname.startsWith("/functions/v1"));
  assert.deepEqual(offenders.map((url) => url.pathname), []);
}

function adminFetch(handlers) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    calls.push(url);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "admin-user" });
    if (url.pathname.endsWith("/rest/v1/rpc/engagera_is_admin")) return response(true);
    for (const [match, handler] of handlers) {
      if (url.pathname.includes(match)) return handler(url, init);
    }
    throw new Error(`unexpected URL: ${url.pathname}`);
  };
  return calls;
}

test("admin routes require an authenticated admin session", async () => {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    calls.push(url);
    throw new Error(`unexpected URL: ${url.pathname}`);
  };

  const anonymous = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/admin/overview"),
    env,
  );
  assert.equal(anonymous.status, 401);
  assert.equal(calls.length, 0);
});

test("non-admin sessions are refused", async () => {
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "regular-user" });
    if (url.pathname.endsWith("/rest/v1/rpc/engagera_is_admin")) return response(false);
    throw new Error(`unexpected URL: ${url.pathname}`);
  };

  const result = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/admin/overview", {
      headers: { Authorization: "Bearer session-token" },
    }),
    env,
  );

  assert.equal(result.status, 403);
  assert.equal((await result.json()).error, "Admin access required");
});

test("admin overview is served natively without an edge function hop", async () => {
  const calls = adminFetch([
    ["/rest/v1/engagera_dataset_candidates", () =>
      response([{ reviewer_status: "pending" }, { reviewer_status: "approved" }])],
    ["/rest/v1/engagera_api_logs", () => response([], 200, { "Content-Range": "0-0/7" })],
    ["/rest/v1/engagera_knowledge_base", () => response([], 200, { "Content-Range": "0-0/3" })],
    ["/rest/v1/engagera_model_registry", () => response([{ model_key: "engagera-lite" }])],
    ["/rest/v1/engagera_training_jobs", () => response([], 200, { "Content-Range": "0-0/1" })],
  ]);

  const result = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/admin/overview", {
      headers: { Authorization: "Bearer session-token" },
    }),
    env,
  );

  assert.equal(result.status, 200);
  const body = await result.json();
  assert.deepEqual(body.datasetCandidates, { pending: 1, approved: 1, rejected: 0 });
  assert.equal(body.apiRequests30d, 7);
  assert.equal(body.knowledgeBaseArticles, 3);
  assert.equal(body.trainingJobsRunning, 1);
  assert.deepEqual(body.models, [{ model_key: "engagera-lite" }]);
  assertNoEdgeFunctionCalls(calls);
});

test("admin dataset download streams the file without exposing the storage host", async () => {
  const calls = adminFetch([
    ["/storage/v1/object/datasets/", () =>
      new Response('{"example":1}\n', {
        status: 200,
        headers: { "Content-Type": "application/jsonl" },
      })],
  ]);

  const result = await worker.fetch(
    new Request(
      "https://api.afuchat.com/v1/ai/admin/dataset-download?path=engagera-dataset-v1.jsonl",
      { headers: { Authorization: "Bearer session-token" } },
    ),
    env,
  );

  assert.equal(result.status, 200);
  assert.equal(await result.text(), '{"example":1}\n');
  assert.equal(result.headers.get("Content-Disposition"), 'attachment; filename="engagera-dataset-v1.jsonl"');
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  assertNoEdgeFunctionCalls(calls);
});

test("reviewer manual override updates the candidate natively", async () => {
  const calls = adminFetch([
    ["/rest/v1/engagera_dataset_candidates", () => response(null, 204)],
    ["/rest/v1/engagera_reviewer_logs", () => response(null, 201)],
  ]);

  const result = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/reviewer/12", {
      method: "PATCH",
      headers: { Authorization: "Bearer session-token", "Content-Type": "application/json" },
      body: JSON.stringify({ status: "approved", notes: "looks good" }),
    }),
    env,
  );

  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true });
  assertNoEdgeFunctionCalls(calls);
});

test("reviewer run rejects an unsupported status", async () => {
  adminFetch([]);

  const result = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/reviewer/12", {
      method: "PATCH",
      headers: { Authorization: "Bearer session-token", "Content-Type": "application/json" },
      body: JSON.stringify({ status: "maybe" }),
    }),
    env,
  );

  assert.equal(result.status, 400);
});

test("dataset export reports when nothing is awaiting a snapshot", async () => {
  const calls = adminFetch([
    ["/rest/v1/engagera_dataset_candidates", () => response([])],
  ]);

  const result = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/dataset-export", {
      method: "POST",
      headers: { Authorization: "Bearer session-token" },
    }),
    env,
  );

  assert.equal(result.status, 400);
  assert.equal((await result.json()).error, "No newly-approved candidates to export");
  assertNoEdgeFunctionCalls(calls);
});
