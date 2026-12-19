import { json, requireAuthenticatedUser } from "./platform.js";
import { CREDIT_PRICING, chargeForCompletion, checkCredits } from "./credits.js";
import { creditGateResponse } from "./credit-response.js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 6_000;

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function stripTags(value) {
  return decodeEntities(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

// Words that carry no subject, so they never decide whether a result is about
// what the caller asked for.
const QUERY_STOPWORDS = new Set([
  "the", "and", "for", "are", "was", "were", "what", "who", "whom", "whose",
  "which", "when", "where", "why", "how", "does", "did", "can", "could",
  "would", "should", "please", "tell", "about", "with", "from", "that", "this",
  "these", "those", "you", "your", "its", "their", "have", "has", "had", "into",
  "out", "not", "but", "all", "any", "more", "most", "some", "than", "then",
  // Words a question is wrapped in. They describe the request, not its
  // subject, so a page must not qualify as a source by containing them.
  "company", "companies", "product", "products", "information", "info",
  "details", "detail", "latest", "recent", "news", "update", "updates",
  "development", "developments", "sector", "industry", "market", "overview",
  "summary", "explain", "describe", "guide", "example", "examples",
]);

function queryTokens(query) {
  return [...new Set(String(query || "").toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])]
    .filter((token) => !QUERY_STOPWORDS.has(token));
}

/**
 * How many of the query's own words a page must mention to count as being
 * about it. A question with more than one subject word needs two of them, so a
 * page that only shares a place ("Uganda") is not mistaken for a page about the
 * actual subject ("Uganda's mining sector").
 */
function requiredTokenMatches(tokens) {
  return Math.min(tokens.length, 2);
}

/** Whether a piece of text is really about what the query asked. */
export function coversQuery(text, query) {
  const tokens = queryTokens(query);
  if (!tokens.length) return true;
  const haystack = String(text ?? "").toLowerCase();
  return tokens.filter((token) => haystack.includes(token)).length >= requiredTokenMatches(tokens);
}

/**
 * Engines answer an obscure query with an unrelated page when they have
 * nothing relevant (a lookup for a small product once returned stock-market
 * threads, and a mining question once returned LinkedIn job ads). A wrong
 * result is worse than none — it grounds the answer in the wrong facts — so
 * only results that mention the query's own subject survive, and the best
 * matches lead.
 */
function keepRelevant(items, query) {
  const tokens = queryTokens(query);
  if (!tokens.length) return items;
  const needed = requiredTokenMatches(tokens);
  return items
    .map((item) => {
      const haystack = `${item.title ?? ""} ${item.description ?? ""} ${item.url ?? ""}`.toLowerCase();
      const score = tokens.filter((token) => haystack.includes(token)).length;
      return { item, score };
    })
    .filter((entry) => entry.score >= needed)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

function hostOf(value) {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function faviconFor(value) {
  const host = hostOf(value);
  return host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64` : "";
}

async function fetchText(url, headers = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    if (!response.ok) return null;
    return (await response.text()).slice(0, 1_500_000);
  } catch {
    return null;
  }
}

export function looksLikeDomain(input) {
  const value = input.trim();
  if (!value || /\s/.test(value)) return null;
  const stripped = value.replace(/^https?:\/\//i, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/[^\s]*)?$/i.test(stripped)) return null;
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

async function probeDomain(input) {
  const name = input.trim().toLowerCase();
  if (
    name.length < 2 ||
    name.length > 63 ||
    /[\s./\\@?#%]/.test(name) ||
    !/^[a-z0-9-]+$/.test(name)
  ) return null;

  const candidates = [
    `https://${name}.com`,
    `https://www.${name}.com`,
    `https://${name}.io`,
    `https://${name}.org`,
    `https://${name}.co`,
    `https://${name}.net`,
    `https://${name}.app`,
    `https://${name}.ai`,
  ];
  const results = await Promise.allSettled(candidates.map(async (candidate) => {
    const response = await fetch(candidate, {
      method: "HEAD",
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(3_000),
      redirect: "follow",
    });
    return response.status < 500 ? (response.url || candidate) : null;
  }));
  return results.find((result) => result.status === "fulfilled" && result.value)?.value ?? null;
}

async function fetchSuggestions(query) {
  if (query.length < 2) return [];
  try {
    const response = await fetch(
      `https://duckduckgo.com/ac/?q=${encodeURIComponent(query)}&type=list`,
      {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!response.ok) return [];
    const data = await response.json();
    if (Array.isArray(data) && Array.isArray(data[1])) return data[1].filter(Boolean).slice(0, 8);
    if (Array.isArray(data)) return data.map((item) => item?.phrase).filter(Boolean).slice(0, 8);
    return [];
  } catch {
    return [];
  }
}

function resolveSearchHref(href) {
  try {
    if (href.includes("uddg=")) {
      const query = href.startsWith("http") ? new URL(href).search : `?${href.split("?")[1] ?? ""}`;
      const value = new URLSearchParams(query).get("uddg");
      return value ? decodeURIComponent(value) : null;
    }
    return href.startsWith("http") ? href : `https:${href}`;
  } catch {
    return null;
  }
}

async function fetchBingRssResults(query, limit, timeoutMs) {
  const xml = await fetchText(
    `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`,
    { Accept: "application/rss+xml, application/xml, text/xml, */*" },
    timeoutMs,
  );
  if (!xml) return [];
  return parseRssFeed(xml, "Bing").slice(0, limit).map((item) => ({
    url: item.url,
    title: item.title,
    description: item.description,
    age: item.age,
    favicon: faviconFor(item.url),
    thumbnail: item.thumbnail ?? null,
  }));
}

/** Bing wraps organic links in a redirect whose target is a base64 parameter. */
function decodeBingHref(href) {
  const value = String(href ?? "").replace(/&amp;/g, "&");
  try {
    const url = new URL(value, "https://www.bing.com");
    const encoded = url.searchParams.get("u");
    if (encoded?.startsWith("a1")) {
      const base64 = encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
      const target = atob(padded);
      if (/^https?:\/\//i.test(target)) return target;
    }
    return /^https?:\/\//i.test(value) ? value : null;
  } catch {
    return null;
  }
}

async function fetchBingHtmlResults(query, limit, timeoutMs) {
  const html = await fetchText(
    `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en-US&mkt=en-US`,
    { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" },
    timeoutMs,
  );
  if (!html) return [];
  const blocks = html.match(/<li class="b_algo"[\s\S]*?(?=<li class="b_algo"|<\/ol>)/g) ?? [];
  const out = [];
  for (const block of blocks) {
    if (out.length >= limit) break;
    const url = decodeBingHref(block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"/)?.[1]);
    if (!url) continue;
    const title = stripTags(block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "");
    const description = stripTags(block.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "").slice(0, 300);
    if (!title) continue;
    out.push({ url, title, description, age: null, favicon: faviconFor(url), thumbnail: null });
  }
  return out;
}

async function fetchDuckDuckGoResults(query, limit, timeoutMs) {
  const html = await fetchText(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" },
    timeoutMs,
  );
  if (!html) return [];
  const titles = [];
  const titleRe = /<a[^>]+class="result__a"[^>]+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = titleRe.exec(html)) !== null && titles.length < limit) {
    const url = resolveSearchHref(decodeEntities(match[1]));
    if (url) titles.push({ url, title: stripTags(match[2]) });
  }
  const snippets = [];
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  while ((match = snippetRe.exec(html)) !== null) snippets.push(stripTags(match[1]));
  return titles.map((item, index) => ({
    ...item,
    description: snippets[index] ?? "",
    age: null,
    favicon: faviconFor(item.url),
    thumbnail: null,
  }));
}

const MAX_ENGINE_RESULTS = 30;

/** Resolves with the first set that actually has matches, not with the first reply. */
function firstRelevant(promises) {
  return new Promise((resolve) => {
    let pending = promises.length;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    if (!pending) {
      resolve([]);
      return;
    }
    for (const promise of promises) {
      promise.then(
        (value) => {
          pending -= 1;
          if (value.length) finish(value);
          else if (pending === 0) finish([]);
        },
        () => {
          pending -= 1;
          if (pending === 0) finish([]);
        },
      );
    }
  });
}

async function fetchWebResults(query, limit = 12, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  // The engines race and the first one with real matches wins, so a slow or
  // degraded engine never delays or blocks a good answer. Every set is filtered
  // for relevance before its limit applies: engines sometimes lead with
  // unrelated blocks, and truncating first threw the real matches away.
  const run = (engine) => engine(query, MAX_ENGINE_RESULTS, timeoutMs)
    .then((raw) => keepRelevant(raw, query).slice(0, limit))
    .catch(() => []);
  const engines = [fetchBingHtmlResults, fetchDuckDuckGoResults, fetchBingRssResults];
  const results = await firstRelevant(engines.map(run));
  if (results.length) return results;
  // Bing answers an unlucky request with unrelated pages and a good one a
  // moment later, so one fresh round is worth the wait before giving up.
  return firstRelevant([fetchBingHtmlResults, fetchDuckDuckGoResults].map(run));
}

/**
 * The site that belongs to a named product or company is authoritative about
 * itself and always current, so it is used when the engines have nothing: a
 * question about a small product can otherwise reach the model with no sources
 * at all. The page has to mention the name itself, which keeps an unrelated
 * domain out.
 */
export async function findOfficialSource(query, { timeoutMs = PAGE_CONTENT_TIMEOUT_MS } = {}) {
  const tokens = queryTokens(query);
  const candidate = tokens[0];
  if (!candidate || candidate.length < 3 || candidate.length > 30) return null;
  const host = candidate.replace(/[^a-z0-9-]/g, "");
  if (!host) return null;
  const urls = [`https://${host}.com`, `https://www.${host}.com`, `https://${host}.ai`, `https://${host}.io`];
  for (const url of urls) {
    const html = await fetchText(url, { Accept: "text/html,application/xhtml+xml" }, timeoutMs);
    if (!html) continue;
    const content = extractReadableText(html).slice(0, 2_000);
    const mentions = (content.toLowerCase().match(new RegExp(host.replace(/-/g, "\\-"), "g")) ?? []).length;
    if (content.length < 200 || mentions < 2) continue;
    // The guessed domain has to be about the question, not just about the
    // first word in it: a place name like "Uganda" must not turn "Uganda's
    // mining sector" into a page about something else entirely.
    if (!coversQuery(content, query)) continue;
    const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim().slice(0, 200) || host;
    return { title, url, snippet: "", content };
  }
  return null;
}

export async function searchWeb(query, limit = 8, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  return fetchWebResults(query, Math.min(Math.max(limit, 1), 12), { timeoutMs });
}

const PAGE_CONTENT_TIMEOUT_MS = 2_500;
const MAX_PAGE_CONTENT_CHARS = 2_000;
const REFERENCE_USER_AGENT = "EngageraBot/1.0 (https://engagera.afuchat.com)";

/**
 * Look the question up on Wikipedia and return the article's plain-text
 * extract. Reference text is already clean and authoritative, so it anchors
 * answers that a general web result only approximates.
 */
export async function fetchReferenceSummary(query, { timeoutMs = PAGE_CONTENT_TIMEOUT_MS, maxChars = 2_000 } = {}) {
  const text = String(query ?? "").trim().slice(0, 300);
  if (!text) return null;
  // Wikimedia rejects a generic browser User-Agent from datacenter IPs with
  // 429, and its policy asks for an identifying one.
  const headers = { Accept: "application/json", "User-Agent": REFERENCE_USER_AGENT };
  try {
    const searchRaw = await fetchText(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(text)}&format=json&srlimit=1&origin=*`,
      headers,
      timeoutMs,
    );
    const title = searchRaw ? JSON.parse(searchRaw)?.query?.search?.[0]?.title : "";
    if (!title) return null;

    const extractRaw = await fetchText(
      `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=${maxChars + 200}&format=json&redirects=1&titles=${encodeURIComponent(title)}`,
      headers,
      timeoutMs,
    );
    const page = extractRaw ? Object.values(JSON.parse(extractRaw)?.query?.pages ?? {})[0] : null;
    const content = typeof page?.extract === "string" ? page.extract.trim().slice(0, maxChars) : "";
    if (!page?.title || content.length < 200) return null;
    // Wikipedia answers with its closest article even when nothing really
    // matches (a lookup for a small product once produced "Ant Group", and a
    // mining question once produced "Economy of Uganda"), and an unrelated
    // article would ground the answer in the wrong subject.
    if (!coversQuery(`${page.title} ${content}`, text)) return null;
    return {
      title: page.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(page.title).replace(/ /g, "_"))}`,
      content,
    };
  } catch {
    return null;
  }
}

/**
 * Reduce an HTML document to its readable body text. Page chrome (scripts,
 * styles, navigation, headers, footers, forms) is dropped so only the article
 * content is handed to the model.
 */
export function extractReadableText(html) {
  const source = String(html ?? "");
  const main = source.match(/<(article|main)\b[\s\S]*?<\/\1>/i)?.[0];
  const body = main && main.length > 500 ? main : source;
  return decodeEntities(
    body
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|form|nav|header|footer|aside|iframe|template)\b[\s\S]*?<\/\1>/gi, " ")
      // A truncated document can end inside one of those blocks; drop the
      // dangling remainder so stylesheet or script text never reaches the model.
      .replace(/<(script|style|noscript|svg|form|nav|header|footer|aside|iframe|template)\b[^>]*>[\s\S]*$/i, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Fetch the actual page behind the top search results, in parallel and within
 * a fixed budget, so answers come from real page contents instead of a snippet.
 */
export async function fetchPageContents(sources, {
  limit = 3,
  maxChars = MAX_PAGE_CONTENT_CHARS,
  timeoutMs = PAGE_CONTENT_TIMEOUT_MS,
} = {}) {
  const picks = (Array.isArray(sources) ? sources : [])
    .filter((source) => source && typeof source.url === "string" && /^https?:\/\//i.test(source.url))
    .slice(0, Math.max(limit, 0));
  if (picks.length === 0) return [];

  const results = await Promise.allSettled(picks.map(async (source) => {
    const html = await fetchText(source.url, { Accept: "text/html,application/xhtml+xml" }, timeoutMs);
    return {
      url: source.url,
      title: typeof source.title === "string" ? source.title : "",
      content: html ? extractReadableText(html).slice(0, maxChars) : "",
    };
  }));

  return results
    .filter((result) => result.status === "fulfilled" && result.value.content.length >= 200)
    .map((result) => result.value);
}

async function fetchImageResults(query, limit = 24) {
  const html = await fetchText(
    `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2&first=1&mkt=en-US`,
    {
      "Accept-Language": "en-US,en;q=0.9",
      Cookie: "SRCHHPGUSR=SRCHLANG=en&NRSLT=-1&VIRDSVN=1; domain=.bing.com",
    },
  );
  if (!html) return [];
  const out = [];
  const seen = new Set();
  const cardRe = /class="iusc"[^>]*\sm="([^"]+)"/g;
  let match;
  while ((match = cardRe.exec(html)) !== null && out.length < limit) {
    try {
      const data = JSON.parse(decodeEntities(match[1]));
      if (typeof data.murl !== "string" || !data.murl || seen.has(data.murl)) continue;
      seen.add(data.murl);
      out.push({
        title: typeof data.t === "string" ? data.t : query,
        pageUrl: typeof data.purl === "string" ? data.purl : data.murl,
        src: data.murl,
        thumbnail: typeof data.turl === "string" ? data.turl : data.murl,
        ...(typeof data.ow === "number" ? { width: data.ow } : {}),
        ...(typeof data.oh === "number" ? { height: data.oh } : {}),
        source: hostOf(typeof data.purl === "string" ? data.purl : data.murl),
      });
    } catch {
      continue;
    }
  }
  return out;
}

function collectVideoRenderers(node, out, limit) {
  if (!node || out.length >= limit) return;
  if (Array.isArray(node)) {
    for (const item of node) collectVideoRenderers(item, out, limit);
    return;
  }
  if (typeof node === "object") {
    if (node.videoRenderer) out.push(node.videoRenderer);
    for (const value of Object.values(node)) {
      if (out.length >= limit) break;
      collectVideoRenderers(value, out, limit);
    }
  }
}

async function fetchVideoResults(query, limit = 12) {
  const html = await fetchText(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    { "Accept-Language": "en-US,en;q=0.9" },
  );
  const initialData = html?.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/)?.[1];
  if (!initialData) return [];
  try {
    const renderers = [];
    collectVideoRenderers(JSON.parse(initialData), renderers, limit * 2);
    const out = [];
    for (const renderer of renderers) {
      if (typeof renderer.videoId !== "string") continue;
      const title = renderer.title?.runs?.[0]?.text ?? renderer.title?.simpleText ?? query;
      const thumbnails = renderer.thumbnail?.thumbnails ?? [];
      const owner = renderer.longBylineText?.runs?.[0]?.text ?? "YouTube";
      out.push({
        title,
        url: `https://www.youtube.com/watch?v=${renderer.videoId}`,
        thumbnail: thumbnails.at(-1)?.url ?? `https://i.ytimg.com/vi/${renderer.videoId}/hqdefault.jpg`,
        duration: renderer.lengthText?.simpleText ?? null,
        publisher: owner,
        age: renderer.publishedTimeText?.simpleText ?? null,
        description: renderer.detailedMetadataSnippets?.[0]?.snippetText?.runs?.map((run) => run.text).join("") ?? "",
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

function parseRssFeed(xml, defaultSource) {
  const items = [];
  const itemRe = /<item[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1];
    const field = (tag) => {
      const raw = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, "i"))?.[1] ?? "";
      return decodeEntities(raw.replace(/<[^>]*>/g, "")).trim();
    };
    const title = field("title");
    const description = field("description");
    const url = block.match(/<link>([^<]+)<\/link>/i)?.[1]?.trim() ?? "";
    const source = block.match(/<source[^>]*>([^<]+)<\/source>/i)?.[1];
    const image = block.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i)?.[1]
      ?? block.match(/<enclosure[^>]+url=["']([^"']+)["']/i)?.[1]
      ?? null;
    const date = field("pubDate");
    if (title && url) items.push({
      title,
      url,
      description: stripTags(description).slice(0, 200),
      thumbnail: image,
      source: source ? decodeEntities(source) : defaultSource,
      age: date || null,
    });
  }
  return items;
}

async function fetchNewsResults(query, limit = 15) {
  const feeds = [
    ["Bing News", `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=RSS`],
    ["Google News", `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`],
  ];
  const lists = await Promise.all(feeds.map(async ([, url]) => {
    const xml = await fetchText(url, { Accept: "application/rss+xml, application/xml, text/xml, */*" });
    // The feed's own name is an internal detail; when an item has no publisher
    // tag, fall back to the article's domain so callers never see the source.
    return xml
      ? parseRssFeed(xml, "").map((item) => ({ ...item, source: item.source || hostOf(item.url) }))
      : [];
  }));
  const seen = new Set();
  return lists.flat()
    .filter((item) => {
      const key = item.title.slice(0, 40).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

async function fetchFinanceResults(query) {
  const [web, news] = await Promise.all([
    fetchWebResults(`${query} stock price market`, 8),
    fetchNewsResults(`${query} stock`, 6),
  ]);
  return [
    ...news.map((item) => ({ ...item, kind: "news" })),
    ...web.map((item) => ({
      kind: "web",
      title: item.title,
      url: item.url,
      description: item.description,
      thumbnail: item.thumbnail,
      source: hostOf(item.url),
      age: item.age,
    })),
  ];
}

// Only a search that reaches the engines is metered. Typing suggestions and
// domain resolve/probe lookups are local work and stay free.
const METERED_SEARCH_TYPES = new Set(["web", "images", "videos", "news", "finance"]);

export async function handleSearchRoute(request, env, url) {
  if (request.method !== "GET") return json(request, { error: "Method not allowed" }, 405);
  const auth = await requireAuthenticatedUser(request, env);
  if (auth.response) return auth.response;
  const principal = { type: "user", userId: auth.user.id };

  const type = url.searchParams.get("type") || "web";
  const query = (url.searchParams.get("q") || "").trim().slice(0, 200);
  if (type === "resolve") return json(request, { domainUrl: looksLikeDomain(query) });
  if (type === "probe") return json(request, { url: query ? await probeDomain(query) : null });
  if (type !== "suggest" && !query) return json(request, { error: "Missing q" }, 400);

  // A metered search is refused before the engines are called when the
  // caller cannot pay for it.
  const metered = METERED_SEARCH_TYPES.has(type);
  if (metered) {
    // The search endpoint is API surface, not the chat: it stays billed in
    // credits even when the caller is signed in.
    const creditCheck = await checkCredits(env, principal, CREDIT_PRICING.search, {
      model: "engagera-search",
      planMetered: false,
    });
    if (!creditCheck.ok) return creditGateResponse(request, creditCheck);
  }

  try {
    if (type === "suggest") return json(request, { suggestions: await fetchSuggestions(query) });
    let payload;
    if (type === "images") payload = { results: await fetchImageResults(query) };
    else if (type === "videos") payload = { results: await fetchVideoResults(query) };
    else if (type === "news") payload = { results: await fetchNewsResults(query) };
    else if (type === "finance") payload = { results: await fetchFinanceResults(query) };
    else {
      const results = await fetchWebResults(query);
      if (results.length) payload = { results };
      else {
        // A product the engines have nothing on is still answered by its own site.
        const official = await findOfficialSource(query).catch(() => null);
        payload = {
          results: official
            ? [{
              title: official.title,
              url: official.url,
              description: official.snippet,
              age: null,
              favicon: faviconFor(official.url),
              thumbnail: null,
            }]
            : [],
        };
      }
    }
    if (metered) {
      await chargeForCompletion(env, principal, {
        model: "engagera-search",
        credits: CREDIT_PRICING.search,
        reason: "search",
        planMetered: false,
      });
    }
    return json(request, payload);
  } catch (error) {
    console.error("Engagera search request failed", String(error));
    return json(request, { error: "Search is temporarily unavailable" }, 502);
  }
}
