import { json } from "./platform.js";

/**
 * A metered request only runs when the caller can pay for it. The balance
 * itself is the AfuChat Acoin balance minus Engagera spend, so the caller is
 * told exactly what they have and what the request needs — and which code to
 * act on to top up and call again.
 */
export function creditGateResponse(request, check) {
  if (check.reason === "unavailable") {
    return json(request, {
      error: "Your credit balance is temporarily unavailable. Please retry shortly.",
      code: "credits_unavailable",
    }, 503, { "Retry-After": "5" });
  }
  return json(request, {
    error: `Not enough credits for this request. You have ${check.balance.available} credits and it needs about ${check.required}. Add Acoin in AfuChat to top up, then try again.`,
    code: "insufficient_credits",
    balance: check.balance,
    required: check.required,
  }, 402);
}
