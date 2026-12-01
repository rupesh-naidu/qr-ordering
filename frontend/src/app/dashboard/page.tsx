"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { getSupabase } from "@/lib/supabase";
import { apiFetch, ApiError, type Me } from "@/lib/api";
import CreateRestaurant from "@/components/CreateRestaurant";
import StaffPanel from "@/components/StaffPanel";
import MenuPanel from "@/components/MenuPanel";
import TablesPanel from "@/components/TablesPanel";

const ROLE_HINT: Record<string, string> = {
  owner: "Manage your menu, tables and team.",
  waiter: "Take, accept and serve orders.",
  kitchen: "See what to cook and mark orders ready.",
};

export default function DashboardPage() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const configured = getSupabase() !== null;

  // Watch the login state. No session means go to the sign-in page.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;

    supabase.auth.getSession().then(({ data }) => {
      if (data.session) setSession(data.session);
      else router.replace("/login");
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      if (next) setSession(next);
      else router.replace("/login");
    });
    return () => data.subscription.unsubscribe();
  }, [router]);

  const token = session?.access_token;
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => {
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  // Ask the backend who this user is and which restaurants they belong to.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    const timer = setTimeout(() => setSlow(true), 4000);
    apiFetch<Me>("/me", token)
      .then((data) => {
        if (!cancelled) setMe(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Something went wrong.");
      })
      .finally(() => {
        clearTimeout(timer);
        if (!cancelled) setSlow(false);
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, reloadKey]);

  async function signOut() {
    await getSupabase()?.auth.signOut();
    router.replace("/login");
  }

  if (!configured) {
    return (
      <main className="mx-auto max-w-md px-5 pt-16">
        <h1 className="font-display text-2xl font-bold">Login is not set up</h1>
        <p className="mt-2 text-muted">The Supabase settings are missing on this site.</p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-5 pb-20 pt-8">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-bold">Dashboard</h1>
          <p className="mt-0.5 truncate text-sm text-muted">{session?.user.email ?? "…"}</p>
        </div>
        <button onClick={signOut} className="btn btn-secondary">
          Sign out
        </button>
      </header>

      {!me && !error && (
        <div className="mt-8 space-y-4" aria-busy="true">
          <div className="h-36 animate-pulse rounded-2xl bg-line" />
          <p className="text-sm text-muted" role="status">
            {slow ? "Waking up the server. The free plan can take up to a minute after a quiet spell…" : "Loading…"}
          </p>
        </div>
      )}

      {error && (
        <div className="alert alert-error mt-6">
          {error}{" "}
          <button onClick={reload} className="font-semibold underline">
            Try again
          </button>
        </div>
      )}

      {me && token && (
        <div className="mt-8 space-y-10">
          {me.memberships.length === 0 && me.can_create_restaurant && (
            <CreateRestaurant token={token} onCreated={reload} />
          )}
          {me.memberships.length === 0 && !me.can_create_restaurant && (
            <div className="card">
              <h2 className="font-display text-2xl font-bold">You are signed in, but not part of a restaurant yet</h2>
              <p className="mt-2">
                If you work at a restaurant, ask your owner to add <strong>{me.email}</strong> to their team, then
                refresh this page.
              </p>
              <p className="mt-2 text-muted">
                If you want to set up your own restaurant, ask the platform owner to approve this email.
              </p>
              <button onClick={reload} className="btn btn-secondary mt-4">
                Check again
              </button>
            </div>
          )}

          {me.memberships.map((m) => (
            <div key={m.restaurant_id} className="space-y-5">
              <div className="card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-2xl font-bold">{m.name}</h2>
                  <span className="chip bg-brand-tint text-brand-deep">{m.role}</span>
                </div>
                <p className="mt-1 text-sm text-muted">/r/{m.slug}</p>
                <p className="mt-3">{ROLE_HINT[m.role]}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {(m.role === "waiter" || m.role === "owner") && (
                    <Link href={`/waiter/${m.restaurant_id}`} className="btn btn-primary btn-lg">
                      Open waiter screen
                    </Link>
                  )}
                  {(m.role === "kitchen" || m.role === "owner") && (
                    <Link href={`/kitchen/${m.restaurant_id}`} className="btn btn-primary btn-lg">
                      Open kitchen screen
                    </Link>
                  )}
                </div>
              </div>
              {m.role === "owner" && <MenuPanel restaurantId={m.restaurant_id} token={token} />}
              {m.role === "owner" && (
                <div className="grid items-start gap-5 md:grid-cols-2">
                  <TablesPanel restaurantId={m.restaurant_id} token={token} />
                  <StaffPanel restaurantId={m.restaurant_id} token={token} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
