import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("product-domain health endpoint is served by the Engagera Worker", async () => {
  const response = await worker.fetch(
    new Request("https://engagera.afuchat.com/v1/healthz"),
    {},
  );

  assert.equal(response.status, 200);
  assert.equal((await response.json()).worker, "engagera-api");
});

test("the API host remains fenced to the existing AI namespace", async () => {
  const outsideAi = await worker.fetch(
    new Request("https://api.afuchat.com/v1/auth/session"),
    {},
  );
  const root = await worker.fetch(
    new Request("https://api.afuchat.com/healthz"),
    {},
  );
  const ai = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/healthz"),
    {},
  );

  assert.equal(outsideAi.status, 404);
  assert.equal(root.status, 404);
  assert.equal(ai.status, 200);
});

test("the product host does not expose the AI integration path", async () => {
  const response = await worker.fetch(
    new Request("https://engagera.afuchat.com/v1/ai/healthz"),
    {},
  );

  assert.equal(response.status, 404);
});

test("product auth routes require an authenticated session", async () => {
  const response = await worker.fetch(
    new Request("https://engagera.afuchat.com/v1/auth/session"),
    {},
  );

  assert.equal(response.status, 401);
});

test("preflight is accepted for the product API", async () => {
  const response = await worker.fetch(
    new Request("https://engagera.afuchat.com/v1/conversations", {
      method: "OPTIONS",
      headers: { Origin: "https://engagera.afuchat.com" },
    }),
    {},
  );

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://engagera.afuchat.com");
});
