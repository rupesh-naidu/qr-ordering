"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { getSupabase } from "./supabase";
import { apiFetch, ApiError, type Me, type OrderStatus, type StaffOrder, type StaffOrders } from "./api";

export type Move = "accepted" | "declined" | "preparing" | "ready" | "served";
const POLL_MS = 15000; // safety net in case the live connection drops

/**
 * Everything a staff screen needs: who is logged in, whether their role may see this screen,
 * the live order list, and the buttons that move an order forward.
 *
 * Live updates come from Supabase Realtime. The list itself is always re-read from our own
 * backend, and every status change goes through our backend, which checks the role.
 */
export function useStaffOrders(restaurantId: string, allowedRoles: readonly string[]) {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [data, setData] = useState<StaffOrders | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [live, setLive] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const token = session?.access_token;
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const configured = getSupabase() !== null;

  // Who is logged in? No session means go to the sign-in page.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    supabase.auth.getSession().then(({ data: d }) => {
      if (d.session) setSession(d.session);
      else router.replace("/login");
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, next) => {
      if (next) setSession(next);
      else router.replace("/login");
    });
    return () => sub.subscription.unsubscribe();
  }, [router]);

  // Is this person allowed on this screen of this restaurant?
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiFetch<Me>("/me", token)
      .then((me) => {
        if (cancelled) return;
        const m = me.memberships.find((x) => x.restaurant_id === restaurantId);
        if (!m || !allowedRoles.includes(m.role)) setDenied(true);
        else {
          setRole(m.role);
          setName(m.name);
        }
      })
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Something went wrong."));
    return () => {
      cancelled = true;
    };
  }, [token, restaurantId, allowedRoles]);

  // Load the order list now, and again whenever reloadKey changes.
  useEffect(() => {
    if (!token || !role) return;
    let cancelled = false;
    apiFetch<StaffOrders>(`/restaurants/${restaurantId}/orders`, token)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError(null);
        setNow(Date.now());
      })
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Something went wrong."));
    return () => {
      cancelled = true;
    };
  }, [token, role, restaurantId, reloadKey]);

  // Live updates: the database tells us when any order of this restaurant changes.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase || !role) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase
      .channel(`orders:${restaurantId}:${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "orders", filter: `restaurant_id=eq.${restaurantId}` },
        () => {
          clearTimeout(timer);
          timer = setTimeout(reload, 250); // several changes at once become one refresh
        },
      )
      .subscribe((status) => setLive(status === "SUBSCRIBED"));
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [restaurantId, role, reload]);

  // Safety net: refresh every 15 seconds anyway, and keep the "x min ago" labels fresh.
  useEffect(() => {
    const id = setInterval(() => {
      setReloadKey((k) => k + 1);
      setNow(Date.now());
    }, POLL_MS);
    return () => clearInterval(id);
  }, []);

  async function move(order: StaffOrder, to: Move) {
    if (!token) return;
    setBusyId(order.id);
    setError(null);
    try {
      await apiFetch(`/restaurants/${restaurantId}/orders/${order.id}/status`, token, {
        method: "POST",
        body: JSON.stringify({ status: to }),
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
    reload();
    setBusyId(null);
  }

  const by = (...s: OrderStatus[]) => data?.orders.filter((o) => s.includes(o.status)) ?? [];

  return { configured, token, role, name, data, error, denied, live, busyId, now, reload, move, by };
}
