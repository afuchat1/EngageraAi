import React, { useState } from "react";
import AppLayout from "@/components/layout/AppLayout";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Crown, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import { formatCredits } from "@/lib/credits";
import { purchasePlan, usePlans, type SubscriptionPlan } from "@/lib/plans";
import { useConfirm } from "@/hooks/useConfirm";

function PlanCard({
  plan,
  active,
  busy,
  balance,
  onSelect,
}: {
  plan: SubscriptionPlan;
  active: boolean;
  busy: boolean;
  balance: number | null;
  onSelect: (plan: SubscriptionPlan) => void;
}) {
  const affordable = balance === null || balance >= plan.price;
  return (
    <div
      className={`rounded-2xl p-6 flex flex-col ${
        active ? "bg-white text-black" : "bg-white/[0.04] text-white"
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-lg font-bold tracking-tight">{plan.name}</h2>
        {active && (
          <span className="text-[10px] font-mono uppercase tracking-widest px-2 py-1 rounded-lg bg-black text-white">
            Current
          </span>
        )}
      </div>

      <p className={`text-sm font-bold ${active ? "text-black/60" : "text-white/50"}`}>
        {plan.description}
      </p>

      <div className="flex items-end gap-1.5 mt-5 mb-1">
        <span className="text-4xl font-bold tracking-tight">{formatCredits(plan.price)}</span>
        <span className={`text-sm font-bold pb-1 ${active ? "text-black/60" : "text-white/45"}`}>
          Acoin
        </span>
      </div>
      <p className={`text-xs font-bold ${active ? "text-black/50" : "text-white/35"}`}>
        {plan.durationDays === 365 ? "for 1 year" : `for ${plan.durationDays} days`}
      </p>

      <ul className="mt-5 space-y-2 flex-1">
        {plan.features.map((feature) => (
          <li key={feature} className="flex items-start gap-2 text-sm font-medium">
            <Check
              className={`w-4 h-4 mt-0.5 shrink-0 ${active ? "text-black" : "text-white/60"}`}
            />
            <span className={active ? "text-black/80" : "text-white/70"}>{feature}</span>
          </li>
        ))}
      </ul>

      {plan.verification && (
        <p
          className={`flex items-center gap-1.5 text-xs font-bold mt-5 ${
            active ? "text-black/60" : "text-white/45"
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" /> Verified badge included
        </p>
      )}

      <button
        onClick={() => onSelect(plan)}
        disabled={active || busy}
        className={`mt-5 w-full py-2.5 rounded-xl text-sm font-bold transition-colors disabled:opacity-50 ${
          active
            ? "bg-black text-white"
            : "bg-white text-black hover:bg-white/90"
        }`}
      >
        {active ? (
          "Active on your account"
        ) : busy ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Purchasing…
          </span>
        ) : affordable ? (
          "Upgrade with Acoin"
        ) : (
          "Not enough Acoin"
        )}
      </button>
    </div>
  );
}

export default function Upgrade() {
  const { data, isLoading, isError } = usePlans();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const subscription = data?.subscription ?? null;
  // The purchase spends the AfuChat wallet balance, so affordability follows
  // that balance — not the credits left after Engagera's API spend.
  const balance = data?.balance?.acoin ?? null;

  const handleSelect = async (plan: SubscriptionPlan) => {
    const replacing = Boolean(subscription);
    const ok = await confirm({
      title: `${replacing ? "Switch to" : "Upgrade to"} ${plan.name}?`,
      description: `${formatCredits(plan.price)} Acoin will be charged to your AfuChat balance. The same ${plan.name} subscription starts on your AfuChat account, so both AfuChat and Engagera get the higher plan and AI allowance.`,
      confirmLabel: `${replacing ? "Switch" : "Upgrade"} · ${formatCredits(plan.price)} Acoin`,
      cancelLabel: "Cancel",
      destructive: false,
    });
    if (!ok) return;

    setBusyPlan(plan.id);
    setNotice(null);
    try {
      const result = await purchasePlan(plan.id, replacing);
      if (!result.success) {
        setNotice({
          kind: "error",
          text:
            result.code === "insufficient_acoin"
              ? `You need ${formatCredits(result.required ?? plan.price)} Acoin but have ${formatCredits(result.current ?? balance ?? 0)}. Top up Acoin in AfuChat, then try again.`
              : result.message,
        });
        return;
      }
      setNotice({
        kind: "ok",
        text: `${plan.name} is active on your AfuChat account. AfuChat and Engagera now share the same plan and AI allowance.`,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["plans"] }),
        queryClient.invalidateQueries({ queryKey: ["credits"] }),
      ]);
    } catch {
      setNotice({ kind: "error", text: "The purchase could not be completed. Please retry." });
    } finally {
      setBusyPlan(null);
    }
  };

  return (
    <AppLayout title="Upgrade">
      <div className="max-w-5xl">
        <div className="rounded-2xl bg-white/[0.04] p-5 mb-6">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-white/[0.08] flex items-center justify-center shrink-0">
              <Crown className="w-4 h-4 text-white/70" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Upgrade your AfuChat plan</h1>
              <p className="text-sm font-medium text-white/55 mt-1 leading-relaxed">
                Engagera runs on your AfuChat plan. Buying a plan here spends Acoin from your
                AfuChat balance and activates the same subscription on your AfuChat account — so
                AfuChat and Engagera share one plan, one expiry and the same daily AI allowance.
              </p>
              <p className="text-sm font-bold text-white/70 mt-3">
                {isLoading ? "—" : `${formatCredits(balance ?? 0)} Acoin in your AfuChat wallet`}
              </p>
            </div>
          </div>
        </div>

        {subscription && (
          <div className="rounded-2xl bg-white/[0.04] p-5 mb-6 flex flex-wrap items-center gap-2">
            <Sparkles className="w-4 h-4 text-white/60" />
            <p className="text-sm font-bold">
              {data?.plans.find((plan) => plan.id === subscription.planId)?.name ?? "Plan"} active
            </p>
            <p className="text-sm font-medium text-white/50">
              until {new Date(subscription.expiresAt).toLocaleDateString()}
            </p>
          </div>
        )}

        {notice && (
          <div
            className={`rounded-2xl p-4 mb-6 text-sm font-bold ${
              notice.kind === "ok" ? "bg-white text-black" : "bg-white/[0.08] text-white"
            }`}
          >
            {notice.text}
          </div>
        )}

        {isError && (
          <div className="rounded-2xl bg-white/[0.04] p-5 text-sm font-bold text-white/70">
            Plans could not be loaded. Refresh the page to try again.
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-3">
          {isLoading
            ? [0, 1, 2].map((i) => (
                <div key={i} className="rounded-2xl bg-white/[0.04] p-6 h-72 animate-pulse" />
              ))
            : (data?.plans ?? []).map((plan) => (
                <PlanCard
                  key={plan.id}
                  plan={plan}
                  active={subscription?.planId === plan.id}
                  busy={busyPlan === plan.id}
                  balance={balance}
                  onSelect={handleSelect}
                />
              ))}
        </div>
      </div>
    </AppLayout>
  );
}
