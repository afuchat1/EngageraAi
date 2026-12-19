// A funded-account stub for tests whose subject is not billing.
//
// Every metered AI request now checks the caller's credits first. A test mock
// that is about something else (prompt passthrough, streaming, persistence)
// should not have to model the credit RPCs, so it answers them through this
// helper and stays focused on its own subject. Credits themselves are covered
// in credits.test.mjs, which does not use this stub.

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export function creditStub(url) {
  if (url.pathname === "/rest/v1/rpc/engagera_credit_summary") {
    return jsonResponse({ acoin: 100_000, spent: 0, available: 100_000 });
  }
  if (url.pathname === "/rest/v1/rpc/engagera_charge_credits") {
    return jsonResponse({ ok: true, charged: 1, available_after: 99_999 });
  }
  // AfuChat's own plan allowance, called with the signed-in user's session.
  if (url.pathname === "/rest/v1/rpc/get_ai_quota") {
    return jsonResponse({ allowed: true, used: 1, limit: 200, remaining: 199, tier: "gold" });
  }
  if (url.pathname === "/rest/v1/rpc/consume_ai_quota") {
    return jsonResponse({ allowed: true, used: 2, limit: 200, remaining: 198, tier: "gold" });
  }
  return null;
}
