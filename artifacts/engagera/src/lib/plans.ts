import { useQuery } from "@tanstack/react-query";
import { apiUrl, getAccessToken } from "@/lib/engagera";

// Plans are AfuChat's own subscription plans. Buying one here spends Acoin on
// the AfuChat account and activates the same subscription there, so the daily
// AI allowance in both apps goes up together.

export interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  price: number;
  durationDays: number;
  tier: string;
  verification: boolean;
  features: string[];
}

export interface ActiveSubscription {
  planId: string;
  startedAt: string;
  expiresAt: string;
  acoinPaid: number;
}

export interface PlanCatalog {
  plans: SubscriptionPlan[];
  subscription: ActiveSubscription | null;
  balance: { acoin: number; spent: number; available: number } | null;
}

export interface PurchaseResult {
  success: boolean;
  code?: string;
  message: string;
  expiresAt?: string | null;
  acoin?: number;
  verified?: boolean;
  required?: number;
  current?: number;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function fetchPlans(): Promise<PlanCatalog> {
  const response = await fetch(apiUrl("/plans"), { headers: await authHeaders() });
  if (!response.ok) throw new Error("Could not load plans");
  return response.json();
}

export function usePlans(enabled = true) {
  return useQuery<PlanCatalog>({
    queryKey: ["plans"],
    queryFn: fetchPlans,
    enabled,
    staleTime: 30_000,
  });
}

export async function purchasePlan(planId: string, replaceActive: boolean): Promise<PurchaseResult> {
  const response = await fetch(apiUrl("/plans/subscribe"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ planId, replaceActive }),
  });
  const data = await response.json().catch(() => null);
  if (!data) return { success: false, message: "The plans service did not answer. Please retry." };
  return data as PurchaseResult;
}
