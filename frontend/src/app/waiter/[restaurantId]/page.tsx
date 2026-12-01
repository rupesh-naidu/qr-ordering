"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { getSupabase } from "@/lib/supabase";
import OrderEditor from "@/components/OrderEditor";
import { apiFetch, ApiError, formatMoney, type Me, type StaffOrder, type StaffOrders } from "@/lib/api";

type Move = "accepted" | "declined" | "preparing" | "ready" | "served";

const POLL_MS = 15000; // safety net in case the live connection drops

function ago(iso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min ago`;
}

function OrderCard({
  order,
  currency,
  now,
  role,
  busyId,
  onMove,
  onEdit,
}: {
  order: StaffOrder;
  currency: string;
  now: number;
  role: string;
  busyId: string | null;
  onMove: (o: StaffOrder, to: Move) => void;
  onEdit: (o: StaffOrder) => void;
}) {
  const busy = busyId === order.id;
  const isOwner = role === "owner";
  const btn = "rounded px-3 py-1.5 text-sm font-medium disabled:opacity-40";
  const tone =
    order.status === "placed" ? "border-amber-400 bg-amber-50" : order.status === "ready" ? "border-green-500 bg-green-50" : "bg-white";
  return (
    <li className={`rounded-lg border p-3 ${tone}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          #{order.order_number} · Table {order.table}
        </h3>
        <span className="text-xs text-gray-500">{ago(order.created_at, now)}</span>
      </div>
      <ul className="mt-2 space-y-0.5 text-sm">
        {order.items.map((i, n) => (
          <li key={n}>
            <strong>{i.quantity} ×</strong> {i.name}
            {i.label && <span className="text-gray-500"> ({i.label})</span>}
            {i.note && <span className="text-gray-500"> – {i.note}</span>}
          </li>
        ))}
      </ul>
      {order.note && <p className="mt-2 rounded bg-white/70 p-2 text-sm italic">“{order.note}”</p>}
      <p className="mt-2 text-sm text-gray-600">
        Total {formatMoney(order.total, currency)}
        {order.edited_by_waiter && <span className="ml-2 text-xs text-amber-700">edited by staff</span>}
      </p>

      <div className="mt-2 flex flex-wrap gap-2">
        {order.status === "placed" && (
          <>
            <button disabled={busy} onClick={() => onMove(order, "accepted")} className={`${btn} bg-green-700 text-white`}>
              Accept
            </button>
            <button disabled={busy} onClick={() => onEdit(order)} className={`${btn} border`}>
              Edit items
            </button>
            <button
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Decline order #${order.order_number}?`)) onMove(order, "declined");
              }}
              className={`${btn} border border-red-700 text-red-700`}
            >
              Decline
            </button>
          </>
        )}
        {order.status === "accepted" && isOwner && (
          <button disabled={busy} onClick={() => onMove(order, "preparing")} className={`${btn} border`}>
            Start preparing
          </button>
        )}
        {order.status === "preparing" && isOwner && (
          <button disabled={busy} onClick={() => onMove(order, "ready")} className={`${btn} border`}>
            Mark ready
          </button>
        )}
        {order.status === "ready" && (
          <button disabled={busy} onClick={() => onMove(order, "served")} className={`${btn} bg-black text-white`}>
            Mark served
          </button>
        )}
        {(order.status === "accepted" || order.status === "preparing") && !isOwner && (
          <span className="text-sm text-gray-500">{order.status === "accepted" ? "Waiting for the kitchen" : "Being prepared"}</span>
        )}
      </div>
    </li>
  );
}

function Section({ title, hint, orders, ...rest }: { title: string; hint?: string; orders: StaffOrder[] } & Omit<React.ComponentProps<typeof OrderCard>, "order">) {
  return (
    <section className="mt-6">
      <h2 className="text-lg font-semibold">
        {title} <span className="text-sm font-normal text-gray-500">({orders.length})</span>
      </h2>
      {orders.length === 0 ? (
        <p className="mt-1 text-sm text-gray-400">{hint ?? "Nothing here."}</p>
      ) : (
        <ul className="mt-2 space-y-3">
          {orders.map((o) => (
            <OrderCard key={o.id} order={o} {...rest} />
          ))}
        </ul>
      )}
    </section>
  );
}

function WaiterView() {
  const { restaurantId } = useParams<{ restaurantId: string }>();
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [data, setData] = useState<StaffOrders | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [live, setLive] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const token = session?.access_token;
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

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

  // Is this person allowed on this restaurant's waiter screen?
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiFetch<Me>("/me", token)
      .then((me) => {
        if (cancelled) return;
        const m = me.memberships.find((x) => x.restaurant_id === restaurantId);
        if (!m || m.role === "kitchen") setDenied(true);
        else {
          setRole(m.role);
          setName(m.name);
        }
      })
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Something went wrong."));
    return () => {
      cancelled = true;
    };
  }, [token, restaurantId]);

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
      .channel(`orders:${restaurantId}`)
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

  const waiting = data?.orders.filter((o) => o.status === "placed").length ?? 0;
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) New orders` : "Waiter";
  }, [waiting]);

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

  if (!getSupabase()) {
    return <main className="p-6 text-red-700">Login is not set up on this site yet.</main>;
  }
  if (denied) {
    return (
      <main className="mx-auto max-w-md p-6">
        <p className="rounded bg-red-50 p-4 text-red-800">You do not have access to this screen.</p>
        <Link href="/dashboard" className="mt-3 inline-block underline">
          Back to the dashboard
        </Link>
      </main>
    );
  }
  if (!role || !data) {
    return <main className="p-6 text-gray-500">{error ?? "Loading orders… (the free server can take up to a minute to wake)"}</main>;
  }

  const by = (...s: StaffOrder["status"][]) => data.orders.filter((o) => s.includes(o.status));
  const common = { currency: data.currency, now, role, busyId, onMove: move, onEdit: (o: StaffOrder) => setEditingId(o.id) };
  const editing = data.orders.find((o) => o.id === editingId);

  return (
    <main className="mx-auto max-w-2xl p-4 pb-16">
      <header className="flex items-center justify-between gap-3">
        <div>
          <Link href="/dashboard" className="text-sm text-gray-500 underline">
            Dashboard
          </Link>
          <h1 className="text-xl font-bold">{name}: orders</h1>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${live ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-600"}`}>
          {live ? "Live" : "Refreshing every 15 s"}
        </span>
      </header>

      {error && <p className="mt-3 rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      <Section title="New orders" hint="No new orders. They appear here by themselves." orders={by("placed")} {...common} />
      <Section title="In the kitchen" orders={by("accepted", "preparing")} {...common} />
      <Section title="Ready to serve" orders={by("ready")} {...common} />

      <details className="mt-6">
        <summary className="cursor-pointer text-lg font-semibold">Finished ({by("served", "declined", "cancelled").length})</summary>
        <ul className="mt-2 divide-y rounded border bg-white text-sm">
          {[...by("served", "declined", "cancelled")].reverse().map((o) => (
            <li key={o.id} className="flex justify-between p-2">
              <span>
                #{o.order_number} · Table {o.table} · {formatMoney(o.total, data.currency)}
              </span>
              <span className={o.status === "served" ? "text-gray-500" : "text-red-700"}>{o.status}</span>
            </li>
          ))}
        </ul>
      </details>

      {editing && token && (
        <OrderEditor
          key={editing.id}
          order={editing}
          restaurantId={restaurantId}
          token={token}
          currency={data.currency}
          onClose={() => setEditingId(null)}
          onChanged={reload}
        />
      )}
    </main>
  );
}

export default function WaiterPage() {
  return (
    <Suspense fallback={<main className="p-6 text-gray-500">Loading…</main>}>
      <WaiterView />
    </Suspense>
  );
}
