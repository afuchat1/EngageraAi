import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";
import { creditStub } from "./support/credits.mjs";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const env = {
  SUPABASE_URL: "https://project.invalid",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function post(path, body) {
  return new Request(`https://api.afuchat.com/v1/ai${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Answers the AfuChat profile lookup and the Admin API user read for one handle. */
function afuchatAccount({ handle, id = "user-1", email = "Member@Example.com" }) {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const credit = creditStub(url);
    if (credit) return credit;
    calls.push(url);
    if (url.pathname === "/rest/v1/profiles") {
      const wanted = (url.searchParams.get("handle") || "").replace(/^ilike\./, "").toLowerCase();
      return jsonResponse(wanted === handle.toLowerCase() ? [{ id }] : []);
    }
    if (url.pathname === `/auth/v1/admin/users/${id}`) {
      return jsonResponse({ id, email });
    }
    throw new Error(`unexpected request: ${url}`);
  };
  return calls;
}

test("the sign-in check resolves an AfuChat username to an account", async () => {
  const calls = afuchatAccount({ handle: "ali_dev" });

  const response = await worker.fetch(post("/auth/account-exists", { identifier: "Ali_Dev" }), env);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.exists, true);
  assert.deepEqual(calls.map((url) => url.pathname), ["/rest/v1/profiles", "/auth/v1/admin/users/user-1"]);
});

test("the sign-in check accepts a leading @ on a username", async () => {
  afuchatAccount({ handle: "ali_dev" });

  const response = await worker.fetch(post("/auth/account-exists", { identifier: "@ali_dev" }), env);
  const body = await response.json();

  assert.equal(body.exists, true);
});

test("the sign-in check reports an unknown username as missing", async () => {
  afuchatAccount({ handle: "ali_dev" });

  const response = await worker.fetch(post("/auth/account-exists", { identifier: "someone_else" }), env);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.exists, false);
});

test("a username signs in with the password of its AfuChat account", async () => {
  const calls = afuchatAccount({ handle: "ali_dev" });
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/auth/v1/token") {
      calls.push(url);
      assert.equal(url.searchParams.get("grant_type"), "password");
      assert.equal(JSON.parse(String(init.body)).email, "member@example.com");
      return jsonResponse({
        access_token: "access-token",
        refresh_token: "refresh-token",
        expires_in: 3600,
        user: { id: "user-1", email: "member@example.com" },
      });
    }
    return previous(input, init);
  };

  const response = await worker.fetch(
    post("/auth/login", { identifier: "ali_dev", password: "correct horse" }),
    env,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.access_token, "access-token");
});

test("an unknown username fails like a wrong password and never reaches the auth service", async () => {
  const calls = afuchatAccount({ handle: "ali_dev" });

  const response = await worker.fetch(
    post("/auth/login", { identifier: "not_a_member", password: "whatever" }),
    env,
  );
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.error_code, "invalid_credentials");
  assert.deepEqual(calls.map((url) => url.pathname), ["/rest/v1/profiles"]);
});

test("an email identifier still signs in without a profile lookup", async () => {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push(url);
    assert.equal(url.pathname, "/auth/v1/token");
    assert.equal(JSON.parse(String(init.body)).email, "person@example.com");
    return jsonResponse({ access_token: "a", refresh_token: "r", expires_in: 3600, user: { id: "u" } });
  };

  const response = await worker.fetch(
    post("/auth/login", { email: "person@example.com", password: "secret" }),
    env,
  );

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
});
