import React, { useEffect } from "react";
import { Switch, Route, Redirect, Router as WouterRouter, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setAuthTokenGetter, setFallbackBearerToken, setGuestSessionId, setUnauthorizedHandler, setUrlMapper } from "@workspace/api-client-react";
import { applyRobots } from "@/hooks/useSEO";
import { API_BASE, AI_API_BASE, engageraAuth, getAccessToken, getGuestSessionId, refreshAccessToken } from "@/lib/engagera";
import { initAnalytics, identifyUser, resetUser } from "@/lib/analytics";
import { useAuth } from "@/hooks/useAuth";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { AlertProvider } from "@/components/ui/alert-toast";

import Landing from "./pages/landing";
import About from "./pages/about";
import SignIn from "./pages/sign-in";
import ForgotPassword from "./pages/forgot-password";
import ResetPassword from "./pages/reset-password";
import Dashboard from "./pages/dashboard";
import Usage from "./pages/usage";
import Upgrade from "./pages/upgrade";
import Docs from "./pages/docs";
import Settings from "./pages/settings";
import AdminOverview from "./pages/admin/overview";
import AdminPlatform from "./pages/admin/platform";
import AdminDataset from "./pages/admin/dataset";
import AdminReviewer from "./pages/admin/reviewer";
import AdminModels from "./pages/admin/models";
import AdminAnalytics from "./pages/admin/analytics";
import AdminStorage from "./pages/admin/storage";
import Generate from "./pages/generate";
import NotFound from "@/pages/not-found";
import { useIsAdmin } from "@/hooks/useIsAdmin";

const queryClient = new QueryClient();

const API_V1 = API_BASE;
const AI_V1 = AI_API_BASE;
// Routes anyone can open, anonymous visitors and crawlers included.
const PUBLIC_ROUTES = new Set([
  "/",
  "/docs",
  "/about",
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/reset-password",
]);

// Routes search engines may index. Everything else (app, admin, auth flows
// that shouldn't rank) is served noindex.
const INDEXABLE_ROUTES = new Set(["/", "/docs", "/about", "/sign-in"]);

setAuthTokenGetter(getAccessToken);
setUnauthorizedHandler(refreshAccessToken);
setFallbackBearerToken(null);
void getGuestSessionId().then(setGuestSessionId);

setUrlMapper((path) => {
  if (path.startsWith("/api/models")) return `${AI_V1}/models${path.slice("/api/models".length)}`;
  if (path.startsWith("/api/api-keys")) return path.replace("/api/api-keys", `${API_V1}/developer/api-keys`);
  if (path.startsWith("/api/usage")) return path.replace("/api/usage", `${API_V1}/usage`);
  if (path.startsWith("/api/dashboard")) return path.replace("/api/dashboard", `${API_V1}/dashboard`);
  if (path.startsWith("/api/chat")) return path.replace("/api/chat", `${AI_V1}/chat`);
  if (path.startsWith("/api/conversations")) return path.replace("/api/conversations", `${API_V1}/conversations`);
  if (path.startsWith("/api/healthz")) return `${API_V1}/healthz`;
  if (path.startsWith("/api/admin")) return path.replace("/api/admin", `${API_V1}/admin`);
  if (path.startsWith("/api/reviewer")) return path.replace("/api/reviewer", `${API_V1}/reviewer`);
  if (path.startsWith("/api/dataset-export")) return path.replace("/api/dataset-export", `${API_V1}/dataset-export`);
  return path;
});

function ProtectedRoute({ component: Component }: { component: React.ComponentType<any> }) {
  const { user, loading } = useAuth();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!loading && !user) {
      setLocation("/sign-in");
    }
  }, [user, loading, setLocation]);

  if (loading || !user) return null;

  return <Component />;
}

function AdminRoute({ component: Component }: { component: React.ComponentType<any> }) {
  const { user, loading } = useAuth();
  const { isAdmin, isLoading, isForbidden } = useIsAdmin();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!loading && !user) {
      setLocation("/sign-in");
    } else if (!loading && user && !isLoading && isForbidden) {
      setLocation("/dashboard");
    }
  }, [user, loading, isLoading, isForbidden, setLocation]);

  if (loading || !user || isLoading || !isAdmin) return null;

  return <Component />;
}

function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const [location, setLocation] = useLocation();
  const pathname = location.split("?")[0] || "/";
  const isPublicRoute = PUBLIC_ROUTES.has(pathname);

  useEffect(() => {
    if (!loading && !user && !isPublicRoute) {
      setLocation(`/sign-in?returnTo=${encodeURIComponent(location)}`);
    }
  }, [isPublicRoute, loading, location, setLocation, user]);

  // Private screens must never be indexed, even though they share this document.
  useEffect(() => {
    applyRobots(INDEXABLE_ROUTES.has(pathname));
  }, [pathname]);

  if (loading) {
    return <div className="min-h-screen bg-black" aria-busy="true" />;
  }

  if (!user && !isPublicRoute) {
    return null;
  }

  return <>{children}</>;
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={Landing} />
      <Route path="/docs" component={Docs} />
      <Route path="/about" component={About} />
      <Route path="/sign-in" component={SignIn} />
      {/* Accounts are created on AfuChat; the old sign-up URL lands on sign-in. */}
      <Route path="/sign-up"><Redirect to="/sign-in" /></Route>
      <Route path="/forgot-password" component={ForgotPassword} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/dashboard"><ProtectedRoute component={Dashboard} /></Route>
      <Route path="/usage"><ProtectedRoute component={Usage} /></Route>
      <Route path="/upgrade"><ProtectedRoute component={Upgrade} /></Route>
      <Route path="/settings"><ProtectedRoute component={Settings} /></Route>
      <Route path="/admin"><AdminRoute component={AdminOverview} /></Route>
      <Route path="/admin/platform"><AdminRoute component={AdminPlatform} /></Route>
      <Route path="/admin/dataset"><AdminRoute component={AdminDataset} /></Route>
      <Route path="/admin/reviewer"><AdminRoute component={AdminReviewer} /></Route>
      <Route path="/admin/models"><AdminRoute component={AdminModels} /></Route>
      <Route path="/admin/analytics"><AdminRoute component={AdminAnalytics} /></Route>
      <Route path="/admin/storage"><AdminRoute component={AdminStorage} /></Route>
      <Route path="/generate"><ProtectedRoute component={Generate} /></Route>
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  const { user } = useAuth();

  useEffect(() => {
    document.documentElement.classList.add("dark");
    initAnalytics();
  }, []);

  useEffect(() => {
    if (user) identifyUser(user.id, user.email);
    else resetUser();
  }, [user]);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ConfirmProvider>
          <AlertProvider>
            <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
              <AuthGate>
                <Router />
              </AuthGate>
            </WouterRouter>
            <Toaster />
          </AlertProvider>
        </ConfirmProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
