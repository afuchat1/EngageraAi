import { useEffect, useState } from "react";
import { engageraAuth, type EngageraSession, type EngageraUser } from "@/lib/engagera";

export function useAuth() {
  const [session, setSession] = useState<EngageraSession | null>(null);
  const [user, setUser] = useState<EngageraUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    engageraAuth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    const {
      data: { subscription },
    } = engageraAuth.onAuthStateChange((_event, session) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signIn = async (identifier: string, password: string) => {
    return engageraAuth.signInWithPassword({ identifier, password });
  };

  const isAccountRegistered = async (identifier: string) => {
    return engageraAuth.isAccountRegistered(identifier);
  };

  const signOut = async () => {
    return engageraAuth.signOut();
  };

  const resetPasswordForEmail = async (email: string) => {
    return engageraAuth.resetPasswordForEmail(email);
  };

  const updatePassword = async (newPassword: string) => {
    return engageraAuth.updateUser({ password: newPassword });
  };

  const avatarCandidate = user?.user_metadata?.avatar_url ?? user?.user_metadata?.picture;
  const avatarUrl = typeof avatarCandidate === "string" ? avatarCandidate : null;
  const nameCandidate = user?.user_metadata?.full_name ?? user?.user_metadata?.name;
  const displayName =
    (typeof nameCandidate === "string" ? nameCandidate : null) ??
    user?.email?.split("@")[0] ??
    null;

  return {
    user,
    session,
    loading,
    avatarUrl,
    displayName,
    signIn,
    isAccountRegistered,
    signOut,
    resetPasswordForEmail,
    updatePassword,
  };
}
