import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("product-domain health endpoint is served by the Engagera Worker", async () => {
  const response = await worker.fetch(
    new Request("https://engagera.afuchat.com/v1/healthz"),
    {},
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.service, "Engagera API");
  assert.equal(body.worker, undefined);
  assert.equal(body.dataPlane, undefined);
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

test("the AI-namespaced tools route reaches the tool handler", async () => {
  const response = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/tools/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
      },
      body: JSON.stringify({ type: "models" }),
    }),
    {},
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.ok(Array.isArray(body.text));
  assert.equal(body.text.every((model) => !("provider" in model)), true);
  assert.equal(body.image[0].id, "engagera-image");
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
