import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";

// Plans are AfuChat's own. These tests pin that the Worker reads the AfuChat
// catalogue and that a purchase goes through AfuChat's purchase_subscription
// function with the caller's own session — so the Acoin charge and the
// subscription land on the AfuChat account, not on an Engagera copy.

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const env = {
  SUPABASE_URL: "https://project.invalid",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
};

const SESSION_TOKEN = "user-session-token";
const PLAN_ID = "86a3f99d-d244-49d4-a228-bd5458c29dd5";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockBackend({ purchase = {}, subscription = [] } = {}) {
  const calls = { purchases: [] };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/auth/v1/user") return jsonResponse({ id: "user-1", email: "dev@example.test" });
    if (url.pathname === "/rest/v1/subscription_plans") {
      return jsonResponse([
        {
          id: PLAN_ID,
          name: "Standard",
          description: "Essential premium features",
          acoin_price: 299,
          duration_days: 30,
          features: ["Verified Badge", "Ad-free experience"],
          grants_verification: true,
          tier: "silver",
        },
      ]);
    }
    if (url.pathname === "/rest/v1/user_subscriptions") return jsonResponse(subscription);
    if (url.pathname === "/rest/v1/rpc/engagera_credit_summary") {
      return jsonResponse({ acoin: 500, spent: 0, available: 500 });
    }
    if (url.pathname === "/rest/v1/rpc/purchase_subscription") {
      calls.purchases.push({
        authorization: init.headers?.Authorization,
        body: JSON.parse(init.body),
      });
      return jsonResponse({
        success: true,
        message: "Subscription purchased successfully!",
        expires_at: "2027-01-18T00:00:00.000Z",
        new_acoin_balance: 201,
        verified: true,
        ...purchase,
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };
  return calls;
}

function plansRequest(path, { method = "GET", body } = {}) {
  return new Request(`https://api.afuchat.com/v1/ai${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${SESSION_TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test("GET /v1/plans returns the AfuChat catalogue and the account's subscription", async () => {
  mockBackend({
    subscription: [
      {
        plan_id: PLAN_ID,
        started_at: "2026-12-01T00:00:00.000Z",
        expires_at: "2026-12-31T00:00:00.000Z",
        acoin_paid: 299,
      },
    ],
  });
  const response = await worker.fetch(plansRequest("/plans"), env);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.plans.length, 1);
  assert.equal(data.plans[0].name, "Standard");
  assert.equal(data.plans[0].price, 299);
  assert.equal(data.plans[0].durationDays, 30);
  assert.equal(data.plans[0].verification, true);
  assert.deepEqual(data.plans[0].features, ["Verified Badge", "Ad-free experience"]);
  assert.equal(data.subscription.planId, PLAN_ID);
  assert.equal(data.balance.available, 500);
});

test("POST /v1/plans/subscribe buys through AfuChat's own function with the caller's session", async () => {
  const calls = mockBackend();
  const response = await worker.fetch(
    plansRequest("/plans/subscribe", { method: "POST", body: { planId: PLAN_ID } }),
    env,
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.success, true);
  assert.equal(data.acoin, 201);
  assert.equal(data.verified, true);
  assert.equal(calls.purchases.length, 1);
  assert.equal(calls.purchases[0].authorization, `Bearer ${SESSION_TOKEN}`);
  assert.deepEqual(calls.purchases[0].body, { p_plan_id: PLAN_ID, p_replace_active: false });
});

test("a purchase with an active plan passes replace_active through", async () => {
  const calls = mockBackend();
  await worker.fetch(
    plansRequest("/plans/subscribe", {
      method: "POST",
      body: { planId: PLAN_ID, replaceActive: true },
    }),
    env,
  );
  assert.equal(calls.purchases[0].body.p_replace_active, true);
});

test("an insufficient ACoin balance is answered as a 402 with what is needed", async () => {
  mockBackend({
    purchase: {
      success: false,
      message: "Insufficient ACoin balance",
      required: 599,
      current: 120,
      new_acoin_balance: undefined,
    },
  });
  const response = await worker.fetch(
    plansRequest("/plans/subscribe", { method: "POST", body: { planId: PLAN_ID } }),
    env,
  );
  assert.equal(response.status, 402);
  const data = await response.json();
  assert.equal(data.success, false);
  assert.equal(data.code, "insufficient_acoin");
  assert.equal(data.required, 599);
  assert.equal(data.current, 120);
});

test("an active subscription without replace is answered as a 409", async () => {
  mockBackend({
    purchase: { success: false, message: "You already have an active subscription. Please wait until it expires or cancel it first." },
  });
  const response = await worker.fetch(
    plansRequest("/plans/subscribe", { method: "POST", body: { planId: PLAN_ID } }),
    env,
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "subscription_active");
});

test("a malformed plan id never reaches the purchase function", async () => {
  const calls = mockBackend();
  const response = await worker.fetch(
    plansRequest("/plans/subscribe", { method: "POST", body: { planId: "standard" } }),
    env,
  );
  assert.equal(response.status, 400);
  assert.equal(calls.purchases.length, 0);
});

test("plans require a signed-in session", async () => {
  mockBackend();
  const response = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/plans"),
    env,
  );
  assert.equal(response.status, 401);
});
