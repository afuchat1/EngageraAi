/** Returns a safe in-app returnTo path from a query string, or null. */
export function safeReturnTo(search: string): string | null {
  const returnTo = new URLSearchParams(search).get("returnTo");
  if (!returnTo || !returnTo.startsWith("/") || returnTo.startsWith("//")) return null;
  return returnTo;
}
