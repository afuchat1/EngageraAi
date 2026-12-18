import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { extractReadableText, fetchPageContents } from "../src/search.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("page extraction keeps article text and drops page chrome", () => {
  const html = `<!doctype html><html><head><title>Story</title>
    <script>var tracker = 1;</script><style>.nav{display:none}</style></head>
    <body>
      <nav>Menu Home About</nav>
      <article><h1>Digital ID rollout</h1>
        <p>Uganda starts its digital ID rollout in March 2027.</p>
        <p>The first phase covers 2.1 million residents.</p></article>
      <footer>Copyright notice</footer>
    </body></html>`;

  const text = extractReadableText(html);

  assert.ok(text.includes("Uganda starts its digital ID rollout in March 2027."));
  assert.ok(text.includes("2.1 million residents"));
  assert.equal(text.includes("var tracker"), false);
  assert.equal(text.includes("Menu Home"), false);
  assert.equal(text.includes("Copyright notice"), false);
});

test("page contents are fetched in parallel and failed pages are skipped", async () => {
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("broken")) return new Response("nope", { status: 500 });
    return new Response(
      `<html><body><article><p>${"Real page content about the topic. ".repeat(20)}</p></article></body></html>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
  };

  const contents = await fetchPageContents([
    { url: "https://news.example/story", title: "Story" },
    { url: "https://broken.example/story", title: "Broken" },
  ]);

  assert.equal(contents.length, 1);
  assert.equal(contents[0].url, "https://news.example/story");
  assert.ok(contents[0].content.includes("Real page content about the topic."));
});
