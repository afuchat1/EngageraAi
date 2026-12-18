import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const env = {
  SUPABASE_URL: "https://project.example",
  SUPABASE_ANON_KEY: "anon-test-key",
};

async function withFetchMock(mock, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const BING_REDIRECT =
  "https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM6Ly9leGFtcGxlLm9yZy9hcnRpY2xl&ntb=1";

test("search endpoints require a valid signed-in user", async () => {
  const response = await worker.fetch(
    new Request("https://engagera.afuchat.com/v1/search?type=web&q=engagera"),
    env,
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Authentication required" });
});

test("Worker-owned web search returns parsed real result links", async () => {
  await withFetchMock(async (input) => {
    const url = String(input);
    if (url.endsWith("/auth/v1/user")) {
      return Response.json({ id: "user-1" });
    }
    if (url.startsWith("https://www.bing.com/search?")) {
      return new Response(`
        <ol id="b_results">
          <li class="b_algo"><h2><a href="${BING_REDIRECT}">Sample result</a></h2>
            <p>A real search excerpt</p></li>
        </ol>
      `);
    }
    throw new Error(`Unexpected external request: ${url}`);
  }, async () => {
    const response = await worker.fetch(
      new Request("https://engagera.afuchat.com/v1/search?type=web&q=sample", {
        headers: { Authorization: "Bearer valid-test-token" },
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      results: [{
        title: "Sample result",
        url: "https://example.org/article",
        description: "A real search excerpt",
        age: null,
        favicon: "https://www.google.com/s2/favicons?domain=example.org&sz=64",
        thumbnail: null,
      }],
    });
  });
});

test("results that do not mention the query's subject are dropped", async () => {
  await withFetchMock(async (input) => {
    const url = String(input);
    if (url.endsWith("/auth/v1/user")) {
      return Response.json({ id: "user-1" });
    }
    if (url.startsWith("https://www.bing.com/search?")) {
      // What Bing actually answered for a small product: unrelated pages.
      return new Response(`
        <ol id="b_results">
          <li class="b_algo"><h2><a href="https://news.example/fox">Fox News headlines</a></h2>
            <p>Breaking news updates.</p></li>
        </ol>
      `);
    }
    if (url.startsWith("https://html.duckduckgo.com/html/")) {
      return new Response(`
        <a class="result__a" href="https://example.org/sample-app">Sample app download</a>
        <a class="result__snippet">The sample app for Android.</a>
      `);
    }
    throw new Error(`Unexpected external request: ${url}`);
  }, async () => {
    const response = await worker.fetch(
      new Request("https://engagera.afuchat.com/v1/search?type=web&q=sample", {
        headers: { Authorization: "Bearer valid-test-token" },
      }),
      env,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.results.map((result) => result.url), ["https://example.org/sample-app"]);
  });
});
