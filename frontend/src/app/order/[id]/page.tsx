"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ApiError, formatMoney, publicFetch, type GuestOrder, type OrderStatus } from "@/lib/api";
import { useStored } from "@/lib/stored";

const STEPS: { status: OrderStatus; label: string }[] = [
  { status: "placed", label: "Sent to staff" },
  { status: "accepted", label: "Accepted" },
  { status: "preparing", label: "Being prepared" },
  { status: "ready", label: "Ready" },
  { status: "served", label: "Served" },
];
const DONE: OrderStatus[] = ["served", "declined", "cancelled"]; // nothing more will change
const MESSAGE: Record<OrderStatus, string> = {
  placed: "Waiting for staff to accept your order. You can still cancel it.",
  accepted: "Staff accepted your order. It can no longer be changed here.",
  preparing: "The kitchen is preparing your food.",
  ready: "Your order is ready.",
  served: "Enjoy your meal! Please pay at the counter.",
  declined: "Sorry, the restaurant could not accept this order. Please speak to a member of staff.",
  cancelled: "This order was cancelled.",
};
type Session = { slug: string; table: string; code: string } | null;
const NO_SESSION: Session = null;

function OrderView() {
  const { id } = useParams<{ id: string }>();
  const session = useStored<Session>("table-session", NO_SESSION);
  const [order, setOrder] = useState<GuestOrder | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Ask the server for the latest status every few seconds until the order is finished.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      publicFetch<GuestOrder>(`/public/orders/${encodeURIComponent(id)}`)
        .then((o) => {
          if (cancelled) return;
          setOrder(o);
          setOffline(false);
          if (!DONE.includes(o.status)) timer = setTimeout(load, 5000);
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof ApiError && (err.status === 404 || err.status === 422)) {
            setFatal("We could not find that order.");
          } else {
            setOffline(true);
            timer = setTimeout(load, 8000);
          }
        });
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, reloadKey]);

  async function cancel() {
    if (!window.confirm("Cancel this order?")) return;
    setBusy(true);
    setActionError(null);
    try {
      setOrder(await publicFetch<GuestOrder>(`/public/orders/${encodeURIComponent(id)}/cancel`, { method: "POST" }));
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Something went wrong.");
      setReloadKey((k) => k + 1); // show what staff did in the meantime
    }
    setBusy(false);
  }

  if (fatal) {
    return (
      <main className="mx-auto max-w-md p-6">
        <p className="rounded bg-red-50 p-4 text-red-800">{fatal}</p>
      </main>
    );
  }
  if (!order) {
    return <main className="mx-auto max-w-md p-6 text-gray-500">{offline ? "Reconnecting…" : "Loading your order…"}</main>;
  }

  const currency = order.restaurant.currency;
  const stepIndex = STEPS.findIndex((s) => s.status === order.status);
  const backHref = session && session.slug === order.restaurant.slug
    ? `/r/${session.slug}?table=${encodeURIComponent(session.table)}&t=${encodeURIComponent(session.code)}`
    : null;

  return (
    <main className="mx-auto max-w-xl p-4 pb-10">
      <p className="text-sm text-gray-500">
        {order.restaurant.name} · Table {order.table}
      </p>
      <h1 className="text-2xl font-bold">Order #{order.order_number}</h1>

      {offline && <p className="mt-2 rounded bg-amber-50 p-2 text-sm text-amber-900">Connection problem. Trying again…</p>}

      <p
        className={`mt-3 rounded p-3 text-sm ${
          order.status === "declined" || order.status === "cancelled" ? "bg-red-50 text-red-800" : "bg-blue-50 text-blue-900"
        }`}
        role="status"
      >
        {MESSAGE[order.status]}
      </p>
      {order.edited_by_waiter && (
        <div className="mt-2 rounded bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-medium">Staff adjusted this order. Please check the items below.</p>
          {order.edits.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {order.edits.map((e, n) => (
                <li key={n}>{e.text}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {stepIndex >= 0 && (
        <ol className="mt-4 flex justify-between text-center text-xs">
          {STEPS.map((s, i) => (
            <li key={s.status} className="flex-1">
              <div
                className={`mx-auto flex h-7 w-7 items-center justify-center rounded-full border text-xs ${
                  i <= stepIndex ? "border-green-700 bg-green-700 text-white" : "text-gray-400"
                }`}
              >
                {i < stepIndex ? "✓" : i + 1}
              </div>
              <p className={`mt-1 ${i === stepIndex ? "font-semibold" : "text-gray-500"}`}>{s.label}</p>
            </li>
          ))}
        </ol>
      )}

      <ul className="mt-5 divide-y rounded border bg-white">
        {order.items.map((i, n) => (
          <li key={n} className="flex justify-between gap-3 p-3 text-sm">
            <span>
              {i.quantity} × {i.name}
              {i.label && <span className="text-gray-500"> ({i.label})</span>}
              {i.note && <span className="block text-xs text-gray-500">{i.note}</span>}
            </span>
            <span>{formatMoney(i.quantity * i.price, currency)}</span>
          </li>
        ))}
        <li className="flex justify-between p-3 font-semibold">
          <span>Total</span>
          <span>{formatMoney(order.total, currency)}</span>
        </li>
      </ul>
      {order.note && <p className="mt-2 text-sm text-gray-600">Your note: {order.note}</p>}

      {actionError && <p className="mt-3 rounded bg-red-50 p-3 text-sm text-red-700">{actionError}</p>}

      <div className="mt-4 flex flex-wrap gap-3">
        {order.can_cancel && (
          <button onClick={cancel} disabled={busy} className="rounded border border-red-700 px-4 py-2 text-sm text-red-700 disabled:opacity-40">
            {busy ? "Cancelling…" : "Cancel order"}
          </button>
        )}
        {backHref && (
          <Link href={backHref} className="rounded bg-black px-4 py-2 text-sm text-white">
            Back to the menu
          </Link>
        )}
      </div>
    </main>
  );
}

export default function OrderPage() {
  return (
    <Suspense fallback={<main className="p-6 text-gray-500">Loading…</main>}>
      <OrderView />
    </Suspense>
  );
}
