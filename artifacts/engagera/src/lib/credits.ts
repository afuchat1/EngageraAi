import { useQuery } from "@tanstack/react-query";
import { apiUrl, getAccessToken } from "@/lib/engagera";

// Engagera credits are the user's AfuChat Acoin balance minus what Engagera
// has charged, so this is a read of the balance — never a second wallet.

export interface CreditBalance {
  acoin: number;
  spent: number;
  available: number;
}

export interface CreditRateCard {
  unit: string;
  creditsPerThousandTokens: number;
  minimumPerRequest: number;
  imageGeneration: number;
  transcription: number;
  search: number;
}

export interface CreditCharge {
  cost: number;
  charged: number;
  reason: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
}

export interface CreditSummary {
  balance: CreditBalance;
  rateCard: CreditRateCard;
  recent: CreditCharge[];
}

export async function fetchCredits(): Promise<CreditSummary> {
  const token = await getAccessToken();
  const response = await fetch(apiUrl("/credits"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error("Could not load credits");
  return response.json();
}

export function useCredits(enabled = true) {
  return useQuery<CreditSummary>({
    queryKey: ["credits"],
    queryFn: fetchCredits,
    enabled,
    staleTime: 20_000,
  });
}

export function formatCredits(value: number | undefined): string {
  return (value ?? 0).toLocaleString();
}
