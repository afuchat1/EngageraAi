import React, { useState } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { logoSrc } from "@/lib/assets";
import { useSEO } from "@/hooks/useSEO";

// Accounts, passwords and resets all live on the AfuChat platform:
// this app only signs in, it never creates or recovers an account.
const REGISTER_URL = "https://afuchat.com/register";
const RESET_URL = "https://afuchat.com/reset-password";

type Step = "identifier" | "password" | "unregistered";

export default function SignIn() {
  useSEO({
    title: "Sign In — Engagera | AfuAI",
    description: "Sign in with your AfuChat account to chat, manage API keys, and track usage.",
    path: "/sign-in",
  });

  const [step, setStep]               = useState<Step>("identifier");
  const [identifier, setIdentifier]   = useState("");
  const [password, setPassword]       = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError]             = useState<string | null>(null);
  const [loading, setLoading]         = useState(false);
  const { signIn, isAccountRegistered } = useAuth();
  const [, setLocation] = useLocation();

  const handleIdentifierSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const account = identifier.trim();
    if (!account) return;

    setLoading(true);
    const { exists, error: lookupError } = await isAccountRegistered(account);
    setLoading(false);

    if (lookupError || exists === null) {
      setError("We couldn't check that account right now. Please try again.");
      return;
    }
    if (!exists) {
      setStep("unregistered");
      return;
    }

    setPassword("");
    setShowPassword(false);
    setStep("password");
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error: authError } = await signIn(identifier.trim(), password);
    if (authError) {
      setError(authError.message);
      setLoading(false);
      return;
    }

    const returnTo = new URLSearchParams(window.location.search).get("returnTo");
    setLocation(returnTo || "/dashboard");
  };

  const backToIdentifier = () => {
    setStep("identifier");
    setPassword("");
    setShowPassword(false);
    setError(null);
  };

  return (
    <div className="min-h-screen bg-black text-white flex flex-col">
      <div className="flex-1 flex items-center justify-center px-4 py-16">
        <div className="w-full max-w-sm">
          <div className="flex flex-col items-center mb-8">
            <img src={logoSrc} alt="Engagera" className="w-10 h-10 rounded-xl mb-4" />
            <h1 className="text-xl font-bold tracking-tight">
              {step === "password" ? "Enter your password" : "Sign in"}
            </h1>
            <p className="text-sm font-medium text-white/50 mt-1 text-center">
              {step === "password"
                ? identifier.trim()
                : "Use your AfuChat account to continue"}
            </p>
          </div>

          <div className="rounded-2xl bg-white/[0.04] p-6">
            {error && (
              <div className="mb-4 rounded-xl bg-white/[0.06] px-4 py-3 text-sm font-semibold text-white">
                {error}
              </div>
            )}

            {step === "identifier" && (
              <form onSubmit={handleIdentifierSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    className="text-xs font-mono uppercase tracking-wider font-semibold text-white/60"
                    htmlFor="identifier"
                  >
                    Email or username
                  </label>
                  <input
                    id="identifier"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    autoFocus
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    className="w-full px-3 py-2.5 bg-white/[0.05] rounded-xl text-sm font-medium outline-none focus:bg-white/[0.08] transition-colors placeholder:text-white/25"
                    placeholder="you@example.com or username"
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-white text-black text-sm font-bold rounded-xl hover:bg-white/90 disabled:opacity-50 transition-colors"
                >
                  {loading ? "Checking…" : "Continue"}
                </button>
              </form>
            )}

            {step === "password" && (
              <form onSubmit={handlePasswordSubmit} className="space-y-4">
                <button
                  type="button"
                  onClick={backToIdentifier}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/60 hover:text-white transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Use a different account
                </button>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      className="text-xs font-mono uppercase tracking-wider font-semibold text-white/60"
                      htmlFor="password"
                    >
                      Password
                    </label>
                    <a
                      href={RESET_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-semibold text-white/70 hover:text-white transition-colors"
                    >
                      Forgot password?
                    </a>
                  </div>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      autoFocus
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-3 pr-11 py-2.5 bg-white/[0.05] rounded-xl text-sm font-medium outline-none focus:bg-white/[0.08] transition-colors placeholder:text-white/25"
                      placeholder="••••••••"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 rounded-lg text-white/50 hover:text-white transition-colors"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-white text-black text-sm font-bold rounded-xl hover:bg-white/90 disabled:opacity-50 transition-colors"
                >
                  {loading ? "Signing in…" : "Continue"}
                </button>
              </form>
            )}

            {step === "unregistered" && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <p className="text-sm font-bold text-white">No account for this email or username yet</p>
                  <p className="text-xs font-medium leading-relaxed text-white/55">
                    Engagera accounts are created on AfuChat. Create one there with this email or username,
                    then come back and sign in.
                  </p>
                </div>

                <a
                  href={REGISTER_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="block w-full py-2.5 bg-white text-black text-sm font-bold rounded-xl hover:bg-white/90 transition-colors text-center"
                >
                  Create an account on AfuChat
                </a>

                <button
                  type="button"
                  onClick={backToIdentifier}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/60 hover:text-white transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Use a different account
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
