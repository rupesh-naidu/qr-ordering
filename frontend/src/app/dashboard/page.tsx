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
      <main className="mx-auto max-w-md p-6">
        <p className="rounded bg-red-50 p-3 text-sm text-red-700">
          Login is not set up yet: the Supabase settings are missing on this site.
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Dashboard</h1>
          <p className="text-sm text-gray-500">{session?.user.email ?? "…"}</p>
        </div>
        <button onClick={signOut} className="rounded border px-3 py-1 text-sm">
          Sign out
        </button>
      </header>

      {!me && !error && (
        <p className="mt-6 text-gray-500">
          {slow
            ? "Waking up the server. The free plan can take up to a minute after a quiet spell…"
            : "Loading…"}
        </p>
      )}

      {error && (
        <div className="mt-6 rounded bg-red-50 p-3 text-sm text-red-700">
          {error}{" "}
          <button onClick={reload} className="underline">
            Try again
          </button>
        </div>
      )}

      {me && token && (
        <div className="mt-6 space-y-6">
          {me.memberships.length === 0 && <CreateRestaurant token={token} onCreated={reload} />}

          {me.memberships.map((m) => (
            <div key={m.restaurant_id}>
              <div className="rounded border p-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold">{m.name}</h2>
                  <span className="rounded bg-gray-100 px-2 py-0.5 text-xs">{m.role}</span>
                </div>
                <p className="mt-1 text-sm text-gray-500">/r/{m.slug}</p>
                <p className="mt-2 text-sm">{ROLE_HINT[m.role]}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(m.role === "waiter" || m.role === "owner") && (
                    <Link href={`/waiter/${m.restaurant_id}`} className="rounded bg-black px-3 py-1.5 text-sm text-white">
                      Open waiter screen
                    </Link>
                  )}
                  {(m.role === "kitchen" || m.role === "owner") && (
                    <Link href={`/kitchen/${m.restaurant_id}`} className="rounded bg-black px-3 py-1.5 text-sm text-white">
                      Open kitchen screen
                    </Link>
                  )}
                </div>
              </div>
              {m.role === "owner" && <MenuPanel restaurantId={m.restaurant_id} token={token} />}
              {m.role === "owner" && <TablesPanel restaurantId={m.restaurant_id} token={token} />}
              {m.role === "owner" && <StaffPanel restaurantId={m.restaurant_id} token={token} />}
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
