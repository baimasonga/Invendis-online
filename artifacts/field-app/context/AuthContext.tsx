import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { setUnauthorizedHandler } from "@/lib/api";
import { DISPATCH_CACHE_PREFIX } from "@/lib/dispatch-cache";
import type { QueueSession } from "@/lib/owned-pod-queue";

export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  role: string;
  districtId: number | null;
}

const LoginResponseSchema = z.object({
  token: z.string().min(1),
  user: z.object({
    id: z.number(),
    username: z.string(),
    fullName: z.string(),
    email: z.string(),
    role: z.string(),
    districtId: z.number().nullable(),
  }),
});

const MeResponseSchema = LoginResponseSchema.shape.user.extend({ isActive: z.boolean().optional() });

interface AuthContextType {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  session: QueueSession | null;
  getSession: () => QueueSession | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AUTH_KEY = "@auth";
const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [session, setSession] = useState<QueueSession | null>(null);
  const sessionRef = useRef<QueueSession | null>(null);
  const generation = useRef(0);
  const storageChain = useRef<Promise<unknown>>(Promise.resolve());
  const [getSession] = useState(() => () => sessionRef.current);

  const withStorageLock = <T,>(operation: () => Promise<T>): Promise<T> => {
    const next = storageChain.current.then(operation, operation);
    storageChain.current = next.catch(() => undefined);
    return next;
  };

  const activate = (usr: AuthUser, tok: string) => {
    const next = { userId: usr.id, token: tok };
    sessionRef.current = next;
    setSession(next);
    setUser(usr);
    setToken(tok);
  };

  const logout = async () => {
    // Stop all in-flight queue stages immediately, not after storage cleanup.
    generation.current++;
    sessionRef.current = null;
    setSession(null);
    setUser(null);
    setToken(null);
    await withStorageLock(async () => {
      await AsyncStorage.removeItem(AUTH_KEY);
      const keys = await AsyncStorage.getAllKeys();
      await AsyncStorage.multiRemove(keys.filter(key => key.startsWith(DISPATCH_CACHE_PREFIX)
        || key.startsWith("@offline_dispatch_pack:") || key.startsWith("@offline_arrival:")));
      // Owned queues and their local media references must survive sign-out.
    });
  };

  useEffect(() => {
    setUnauthorizedHandler(requestToken => {
      if (sessionRef.current?.token === requestToken) void logout().catch(() => {});
    });

    const initialGeneration = generation.current;
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(AUTH_KEY);
        if (stored && generation.current === initialGeneration) {
          const parsed = LoginResponseSchema.parse(JSON.parse(stored));
          activate(parsed.user, parsed.token);
          const restoredSession = sessionRef.current;
          const domain = process.env.EXPO_PUBLIC_DOMAIN;
          if (domain && typeof parsed.token === "string") {
            // Preserve offline launch, but refresh account state when reachable.
            fetch(`https://${domain}/api/auth/me`, { headers: { Authorization: `Bearer ${parsed.token}` } }).then(async (res) => {
              if (sessionRef.current !== restoredSession) return;
              if (res.status === 401 || res.status === 403 || res.status === 404) { await logout(); return; }
              if (!res.ok) return;
              const result = MeResponseSchema.safeParse(await res.json());
              if (sessionRef.current !== restoredSession) return;
              if (!result.success || result.data.isActive === false) { await logout(); return; }
              const { isActive: _isActive, ...freshUser } = result.data;
              // A changed operational identity must not inherit the old queue session.
              if (freshUser.id !== parsed.user.id) { await logout(); return; }
              await withStorageLock(async () => {
                if (sessionRef.current !== restoredSession) return;
                await AsyncStorage.setItem(AUTH_KEY, JSON.stringify({ user: freshUser, token: parsed.token }));
                if (sessionRef.current === restoredSession) setUser(freshUser);
              });
            }).catch(() => {});
          }
        }
      } catch {
        if (generation.current === initialGeneration) await logout().catch(() => {});
      } finally {
        setIsLoading(false);
      }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = async (email: string, password: string) => {
    const domain = process.env.EXPO_PUBLIC_DOMAIN;
    if (!domain) throw new Error("EXPO_PUBLIC_DOMAIN is not configured");
    const signingOut = logout();
    const loginGeneration = generation.current;
    await signingOut;
    const res = await fetch(`https://${domain}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { message?: string }).message ?? "Login failed");
    }
    const raw = await res.json();
    const parsed = LoginResponseSchema.safeParse(raw);
    if (!parsed.success) throw new Error("Unexpected response from server");
    const { token: tok, user: usr } = parsed.data;
    await withStorageLock(async () => {
      if (generation.current !== loginGeneration) throw new Error("Sign-in was interrupted. Please sign in again.");
      await AsyncStorage.setItem(AUTH_KEY, JSON.stringify({ user: usr, token: tok }));
      if (generation.current !== loginGeneration) throw new Error("Sign-in was interrupted. Please sign in again.");
      activate(usr, tok);
    });
  };

  return (
    <AuthContext.Provider value={{ user, token, isLoading, session, getSession, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
