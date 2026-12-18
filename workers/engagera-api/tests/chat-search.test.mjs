import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const env = {
  SUPABASE_URL: "https://project.invalid",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
  OPENROUTER_API_KEY: "test-openrouter",
  OPENROUTER_FREE_MODEL: "vendor/model:free",
};

const PAGE_SENTENCE = "Uganda's digital ID rollout begins in Kampala in March 2027.";
const REFERENCE_SENTENCE = "A national digital ID is a government-issued identity credential.";

function rssFeed() {
  return `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel>
    <item><title>Digital ID rollout announced</title>
      <link>https://news.example/digital-id</link>
      <description>Short search snippet about the rollout.</description></item>
  </channel></rss>`;
}

function pageHtml() {
  return `<html><body><nav>Home About</nav><article>
    <h1>Digital ID rollout</h1>
    <p>${PAGE_SENTENCE}</p>
    <p>${"The first phase covers 2.1 million residents. ".repeat(8)}</p>
  </article><footer>Copyright</footer></body></html>`;
}

test("a direct search request turns web search on for every mode", async () => {
  let searched = false;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("bing.com/search")) {
      searched = true;
      return new Response(rssFeed(), { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    }
    if (url.includes("en.wikipedia.org")) {
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === "https://news.example/digital-id") {
      return new Response(pageHtml(), { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url.includes("openrouter.ai")) {
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: `Per the source, ${PAGE_SENTENCE}` } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([{ id: 8 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Please search the web for the digital ID rollout start date." }],
      model: "engagera-lite",
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(searched, true, "the web is searched without the useAfuBot flag");
  assert.ok(payload.searchInfo?.sources?.length >= 1, "sources are returned to the caller");
});

test("web search grounds the prompt in real page contents", async () => {
  const chatBodies = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("bing.com/search")) {
      return new Response(rssFeed(), { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    }
    if (url.includes("en.wikipedia.org") && url.includes("list=search")) {
      return new Response(JSON.stringify({ query: { search: [{ title: "Digital ID" }] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("en.wikipedia.org") && url.includes("prop=extracts")) {
      return new Response(JSON.stringify({
        query: {
          pages: {
            1: {
              title: "Digital ID",
              extract: `${REFERENCE_SENTENCE} ${"The digital ID rollout is run by the Ministry of ICT. ".repeat(6)}`,
            },
          },
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://news.example/digital-id") {
      return new Response(pageHtml(), { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url.includes("openrouter.ai")) {
      chatBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: `Per the source, ${PAGE_SENTENCE}` } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([{ id: 7 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "When does the digital ID rollout start?" }],
      model: "engagera-auto",
      useAfuBot: true,
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.ok(payload.message.content.includes(PAGE_SENTENCE));

  const systemPrompt = chatBodies[0].messages[0].content;
  assert.ok(systemPrompt.includes(PAGE_SENTENCE), "page body text reaches the model");
  assert.ok(systemPrompt.includes("https://news.example/digital-id"), "the source URL is cited");
  assert.equal(systemPrompt.includes("Short search snippet about the rollout."), false, "snippet is replaced by page content");
  assert.ok(systemPrompt.includes(REFERENCE_SENTENCE), "reference extract reaches the model");
  assert.ok(systemPrompt.includes("https://en.wikipedia.org/wiki/Digital_ID"), "reference URL is cited");
  assert.deepEqual(chatBodies[0].reasoning, { enabled: false }, "reasoning is off for a faster first token");
});

test("a question about a named product gets a live lookup and the real date", async () => {
  const chatBodies = [];
  let searched = false;
  const PRODUCT_SENTENCE = "AfuChat is a social platform for messaging, communities and AI chat.";
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://www.bing.com/search?")) {
      searched = true;
      return new Response(`
        <ol id="b_results">
          <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM6Ly9hZnVjaGF0LmNvbS9hYm91dA">AfuChat social platform</a></h2>
            <p>A short snippet about AfuChat.</p></li>
        </ol>
      `, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url === "https://afuchat.com/about") {
      return new Response(`<html><body><article><p>${PRODUCT_SENTENCE}</p>
        <p>${"Communities, posts, stories and calls in one place. ".repeat(6)}</p></article></body></html>`, {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }
    if (url.includes("en.wikipedia.org")) {
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("openrouter.ai")) {
      chatBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: PRODUCT_SENTENCE } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([{ id: 9 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "What is AfuChat? Tell me about the company and its products." }],
      model: "engagera-auto",
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  assert.equal(searched, true, "a named product is looked up without a current-information keyword");
  const payload = await response.json();
  assert.equal(payload.searchInfo?.sources?.[0]?.url, "https://afuchat.com/about");

  const systemPrompt = chatBodies[0].messages[0].content;
  assert.match(systemPrompt, /Today is .*\d{4}/, "the model is told the real date");
  assert.ok(systemPrompt.includes(PRODUCT_SENTENCE), "the live page text reaches the model");
});

test("when the engines return nothing, the product's own site grounds the answer", async () => {
  const chatBodies = [];
  const SITE_SENTENCE = "AfuChat brings messaging, social sharing, groups and voice calls together.";
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://www.bing.com/search") || url.startsWith("https://html.duckduckgo.com/html/")) {
      // What a degraded engine answers with: pages unrelated to the question.
      return new Response("<html><body><p>Best fitness trackers of 2026.</p></body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }
    if (url.startsWith("https://afuchat.com") || url.startsWith("https://www.afuchat.com")) {
      return new Response(`<html><head><title>AfuChat — Connect, share, and chat</title></head><body><article>
        <p>${SITE_SENTENCE}</p>
        <p>${"AfuChat is a social platform for communities, posts, stories and video. ".repeat(5)}</p>
        </article></body></html>`, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url.includes("en.wikipedia.org")) {
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("openrouter.ai")) {
      chatBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: SITE_SENTENCE } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([{ id: 11 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "What is AfuChat? Tell me about the company and its products." }],
      model: "engagera-auto",
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.searchInfo?.sources?.[0]?.url, "https://afuchat.com");
  const systemPrompt = chatBodies[0].messages[0].content;
  assert.ok(systemPrompt.includes(SITE_SENTENCE), "the site's own words reach the model");
});

test("a search hit whose page cannot be read is never exposed as a source", async () => {
  const chatBodies = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://www.bing.com/search")) {
      // The engine lists a page, but the page itself cannot be read.
      return new Response(`
        <ol id="b_results">
          <li class="b_algo"><h2><a href="https://news.example/unreadable">Digital ID rollout</a></h2>
            <p>A snippet the page never confirmed.</p></li>
        </ol>
      `, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url.startsWith("https://news.example/")) {
      return new Response("blocked", { status: 503 });
    }
    if (url.includes("en.wikipedia.org")) {
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("openrouter.ai")) {
      chatBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "I could not check the web just now." } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([{ id: 14 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Please search the web for the digital ID rollout start date." }],
      model: "engagera-lite",
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.searchInfo, undefined, "an unread listing is not published as a source");
  assert.equal(payload.crawledSources, undefined);

  const systemPrompt = chatBodies[0].messages[0].content;
  assert.equal(systemPrompt.includes("https://news.example/unreadable"), false);
  assert.equal(systemPrompt.includes("A snippet the page never confirmed."), false);
  assert.match(systemPrompt, /No live results came back/);
});

function afuchatHarness(answer) {
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://www.bing.com/search?")) {
      return new Response(`
        <ol id="b_results">
          <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM6Ly9hZnVjaGF0LmNvbS9hYm91dA">AfuChat social platform</a></h2>
            <p>A short snippet about AfuChat.</p></li>
        </ol>
      `, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url === "https://afuchat.com/about") {
      return new Response(`<html><body><article>
        <p>AfuChat is a social platform for messaging, communities and AI chat.</p>
        <p>${"Communities, posts, stories and calls in one place. ".repeat(6)}</p>
        </article></body></html>`, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url.includes("en.wikipedia.org")) {
      return new Response(JSON.stringify({ query: { search: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("openrouter.ai")) {
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: answer } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([{ id: 12 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };
}

async function askAboutAfuchat() {
  return worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "What is AfuChat? Tell me about the company and its products." }],
      model: "engagera-auto",
      stream: false,
    }),
  }), env);
}

test("a fetched page the answer did not use is not published as a source", async () => {
  afuchatHarness("It is a social app people use to talk with friends and follow communities.");

  const response = await askAboutAfuchat();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.searchInfo, undefined, "an unused page is not a source");
  assert.deepEqual(payload.crawledSources, [], "no source cards for an answer that used none");
});

test("a page the answer actually came from is published as a source", async () => {
  afuchatHarness(
    "AfuChat is a social platform for messaging, communities and AI chat, as described at https://afuchat.com/about.",
  );

  const response = await askAboutAfuchat();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.searchInfo?.sources?.[0]?.url, "https://afuchat.com/about");
  assert.equal(payload.crawledSources?.[0]?.url, "https://afuchat.com/about");
});

async function streamAboutAfuchat(answer) {
  afuchatHarness(answer);
  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "What is AfuChat? Tell me about the company and its products." }],
      model: "engagera-auto",
      stream: true,
    }),
  }), env);
  const raw = await response.text();
  const events = raw.split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((payload) => payload && payload !== "[DONE]")
    .map((payload) => JSON.parse(payload));
  return events.find((event) => event.type === "done");
}

test("the streamed done event lists only the pages the answer used", async () => {
  const unused = await streamAboutAfuchat("It is a social app people use to talk with friends.");
  assert.deepEqual(unused.crawledSources, [], "an unused page is not listed");
  assert.equal(unused.searchInfo, undefined);

  const used = await streamAboutAfuchat(
    "AfuChat is a social platform for messaging, communities and AI chat — see https://afuchat.com/about.",
  );
  assert.equal(used.crawledSources?.[0]?.url, "https://afuchat.com/about");
});
