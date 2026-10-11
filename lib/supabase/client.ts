"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cached: SupabaseClient | null = null;

/** Browser client. The anonymous session is persisted in localStorage, which is
 *  what makes a device remember its progress with nobody ever signing in. */
export function supabaseBrowser(): SupabaseClient {
  if (cached) return cached;
  cached = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "cruxmath-auth",
      },
    }
  );
  return cached;
}

/**
 * A short-lived browser client that routes account progress through our
 * Clerk-authenticated server. It does not persist a second Supabase session:
 * Clerk owns account authentication, while the regular browser client above
 * continues to own the optional anonymous device session.
 */
export function supabaseForClerk(): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      // Clerk is verified by our server. Account progress does not depend on
      // separately configuring Clerk JWT trust in the Supabase dashboard.
      accessToken: async () => null,
      global: {
        fetch: async (input, init) => {
          const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
          if (url.pathname === "/rest/v1/user_progress") {
            const headers = new Headers(init?.headers);
            headers.delete("authorization");
            headers.delete("apikey");
            // Always ask for an array; PostgREST's maybeSingle conversion is
            // performed by the browser SDK after it receives the response.
            headers.set("accept", "application/json");
            return fetch(`/api/progress${url.search}`, { ...init, headers, credentials: "same-origin", cache: "no-store" });
          }
          return fetch(input, init);
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }
  );
}

let signingIn: Promise<string | null> | null = null;

/**
 * Return this device's user id, creating an anonymous account the first time.
 *
 * Anonymous sign-in mints a real auth.users row and a JWT, so row level
 * security can enforce that a device only touches its own progress. There is no
 * UI and no prompt. Clearing site data starts a new identity, which is inherent
 * to any no-sign-in scheme.
 *
 * Concurrent callers share one in-flight request so a page with several
 * components cannot create duplicate users.
 */
export async function ensureDeviceUser(): Promise<string | null> {
  const sb = supabaseBrowser();

  // getSession only reads localStorage, so it happily returns a token for a user
  // that no longer exists server side. getUser validates against the server, which
  // is what lets a device recover instead of failing every write with a dead JWT.
  const { data: existing } = await sb.auth.getSession();
  if (existing.session?.user?.id) {
    const { data: verified, error } = await sb.auth.getUser();
    if (verified.user?.id) return verified.user.id;
    // A temporary network/server failure must never discard the identity
    // that owns the student's existing work.
    if (!error || (error.status !== 401 && error.status !== 403)) {
      return existing.session.user.id;
    }
    // Stale token: drop it and mint a fresh anonymous identity below.
    await sb.auth.signOut().catch(() => {});
  }

  if (!signingIn) {
    signingIn = sb.auth
      .signInAnonymously()
      .then(({ data, error }) => {
        if (error) {
          // Most likely cause: anonymous sign-ins are disabled in the project.
          console.warn("[cruxmath] anonymous sign-in failed:", error.message);
          return null;
        }
        return data.user?.id ?? null;
      })
      .finally(() => {
        signingIn = null;
      });
  }
  return signingIn;
}
