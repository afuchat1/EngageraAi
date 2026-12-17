import AsyncStorage from '@react-native-async-storage/async-storage';

export const API_BASE = 'https://api.afuchat.com/v1/ai';
export const AI_API_BASE = 'https://api.afuchat.com/v1/ai';

export interface EngageraUser {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface EngageraSession {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: EngageraUser;
}

type AuthEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED';
type AuthListener = (event: AuthEvent, session: EngageraSession | null) => void;

const SESSION_KEY = 'engagera.session.v1';
const GUEST_KEY = 'engagera.guest.v1';
// Refresh this many seconds before the access token expires so a request never
// leaves with a token that dies mid-flight.
const REFRESH_SKEW_SECONDS = 120;
const listeners = new Set<AuthListener>();
let sessionCache: EngageraSession | null | undefined;
let refreshInFlight: Promise<EngageraSession | null> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

// Only a rejected refresh token means the session is really gone; a network
// blip or a 5xx must never sign the user out.
function isRejectedSession(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 400 || status === 401 || status === 403;
}

function scheduleRefresh(session: EngageraSession | null): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (!session?.refresh_token) return;
  const secondsLeft = session.expires_at - Math.floor(Date.now() / 1000) - REFRESH_SKEW_SECONDS;
  const delay = Math.min(Math.max(secondsLeft, 5) * 1000, 2_000_000_000);
  refreshTimer = setTimeout(() => {
    void refreshSession();
  }, delay);
}

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

export function aiApiUrl(path: string): string {
  return `${AI_API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

function normalizeSession(raw: Record<string, unknown>): EngageraSession | null {
  if (
    typeof raw.access_token !== 'string' ||
    typeof raw.refresh_token !== 'string' ||
    !raw.user ||
    typeof raw.user !== 'object'
  ) {
    return null;
  }
  const expiresIn = Number(raw.expires_in) || 3600;
  return {
    access_token: raw.access_token,
    refresh_token: raw.refresh_token,
    token_type: typeof raw.token_type === 'string' ? raw.token_type : 'bearer',
    expires_in: expiresIn,
    expires_at: Number(raw.expires_at) || Math.floor(Date.now() / 1000) + expiresIn,
    user: raw.user as EngageraUser,
  };
}

async function readStoredSession(): Promise<EngageraSession | null> {
  if (sessionCache !== undefined) return sessionCache;
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    sessionCache = raw ? (JSON.parse(raw) as EngageraSession) : null;
  } catch {
    sessionCache = null;
  }
  return sessionCache;
}

async function storeSession(session: EngageraSession | null, event: AuthEvent): Promise<void> {
  sessionCache = session;
  if (session) await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else await AsyncStorage.removeItem(SESSION_KEY);
  scheduleRefresh(session);
  for (const listener of listeners) listener(event, session);
}

async function responseJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const payload = data as Record<string, unknown>;
    throw Object.assign(
      new Error(String(payload.message ?? payload.msg ?? payload.error_description ?? payload.error ?? `Request failed (${response.status})`)),
      { status: response.status, data },
    );
  }
  return data as T;
}

async function request<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  return responseJson<T>(await fetch(apiUrl(path), { ...init, headers }));
}

export async function getSession(): Promise<EngageraSession | null> {
  const session = await readStoredSession();
  scheduleRefresh(session);
  return session;
}

export async function getAccessToken(): Promise<string | null> {
  const session = await getSession();
  if (!session) return null;
  if (session.expires_at > Math.floor(Date.now() / 1000) + REFRESH_SKEW_SECONDS) return session.access_token;
  const refreshed = await refreshSession();
  if (refreshed) return refreshed.access_token;
  // The refresh failed transiently: keep using the current token while it is
  // still valid instead of dropping the session.
  return session.expires_at > Math.floor(Date.now() / 1000) ? session.access_token : null;
}

async function refreshSession(): Promise<EngageraSession | null> {
  if (refreshInFlight) return refreshInFlight;
  const current = await readStoredSession();
  if (!current?.refresh_token) return null;
  refreshInFlight = (async () => {
    try {
      const raw = await request<Record<string, unknown>>('/auth/refresh', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: current.refresh_token }),
      });
      const refreshed = normalizeSession(raw);
      if (!refreshed) throw new Error('The server returned an invalid session');
      await storeSession(refreshed, 'TOKEN_REFRESHED');
      return refreshed;
    } catch (error) {
      if (!isRejectedSession(error)) {
        console.warn('Engagera session refresh failed; keeping the current session', error);
        return null;
      }
      await storeSession(null, 'SIGNED_OUT');
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export async function getGuestSessionId(): Promise<string> {
  let id = await AsyncStorage.getItem(GUEST_KEY);
  if (!id) {
    id = `mobile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
    await AsyncStorage.setItem(GUEST_KEY, id);
  }
  return id;
}

export const engageraAuth = {
  async getSession() {
    return { data: { session: await getSession() }, error: null };
  },

  onAuthStateChange(callback: AuthListener) {
    listeners.add(callback);
    let active = true;
    void getSession().then((session) => {
      if (active) callback('INITIAL_SESSION', session);
    });
    const subscription = {
      unsubscribe() {
        active = false;
        listeners.delete(callback);
      },
    };
    return { data: { subscription } };
  },

  async signInWithPassword(credentials: { email: string; password: string }) {
    try {
      const raw = await request<Record<string, unknown>>('/auth/login', {
        method: 'POST',
        body: JSON.stringify(credentials),
      });
      const session = normalizeSession(raw);
      if (!session) throw new Error('Sign in succeeded without a valid session');
      await storeSession(session, 'SIGNED_IN');
      return { data: { user: session.user, session }, error: null };
    } catch (error) {
      return { data: { user: null, session: null }, error: error as Error };
    }
  },

  async signUp(credentials: { email: string; password: string }) {
    try {
      const raw = await request<Record<string, unknown>>('/auth/signup', {
        method: 'POST',
        body: JSON.stringify(credentials),
      });
      const session = normalizeSession(raw);
      if (session) await storeSession(session, 'SIGNED_IN');
      return { data: { user: (raw.user as EngageraUser) ?? session?.user ?? null, session }, error: null };
    } catch (error) {
      return { data: { user: null, session: null }, error: error as Error };
    }
  },

  async signOut() {
    const token = await getAccessToken();
    try {
      if (token) await request('/auth/logout', { method: 'POST', body: '{}' }, token);
      await storeSession(null, 'SIGNED_OUT');
      return { error: null };
    } catch (error) {
      await storeSession(null, 'SIGNED_OUT');
      return { error: error as Error };
    }
  },
};
