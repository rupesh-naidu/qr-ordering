"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ApiError, formatMoney, publicFetch, type GuestOrder, type OrderStatus } from "@/lib/api";
import { useStored } from "@/lib/stored";
import Plate from "@/components/Plate";

const STEPS: { status: OrderStatus; short: string; title: string }[] = [
  { status: "placed", short: "Sent", title: "Sent to staff" },
  { status: "accepted", short: "Accepted", title: "Accepted" },
  { status: "preparing", short: "Cooking", title: "Being prepared" },
  { status: "ready", short: "Ready", title: "Ready" },
  { status: "served", short: "Served", title: "Served" },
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
      <main className="mx-auto max-w-md px-5 pt-16">
        <h1 className="font-display text-2xl font-bold">Order not found</h1>
        <p className="mt-2 text-muted">{fatal} Please ask a member of staff.</p>
      </main>
    );
  }
  if (!order) {
    return (
      <main className="mx-auto max-w-xl px-5 pt-8" aria-busy="true">
        <div className="h-8 w-40 animate-pulse rounded-lg bg-line" />
        <div className="mt-6 h-24 animate-pulse rounded-2xl bg-line" />
        <p className="mt-4 text-sm text-muted" role="status">
          {offline ? "Reconnecting…" : "Loading your order…"}
        </p>
      </main>
    );
  }

  const currency = order.restaurant.currency;
  const step = STEPS.findIndex((s) => s.status === order.status);
  const failed = order.status === "declined" || order.status === "cancelled";
  const title = failed ? (order.status === "declined" ? "Not accepted" : "Cancelled") : STEPS[step].title;
  const placedAt = new Date(order.created_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  const backHref =
    session && session.slug === order.restaurant.slug
      ? `/r/${session.slug}?table=${encodeURIComponent(session.table)}&t=${encodeURIComponent(session.code)}`
      : null;

  return (
    <main className="mx-auto max-w-xl px-5 pb-12 pt-6">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-muted">{order.restaurant.name}</p>
          <h1 className="font-display text-[32px] font-bold leading-tight">Order #{order.order_number}</h1>
          <p className="text-sm text-muted">Placed at {placedAt}</p>
        </div>
        <Plate number={order.table} />
      </header>

      {offline && (
        <p className="mt-3 rounded-xl bg-saffron-tint p-3 text-sm text-saffron-ink" role="status">
          Connection problem. Trying again…
        </p>
      )}

      <section
        role="status"
        aria-live="polite"
        className={`mt-5 rounded-2xl p-5 ${failed ? "bg-alert-tint" : "bg-brand-tint"}`}
      >
        <h2 className={`font-display text-2xl font-bold ${failed ? "text-nonveg" : "text-brand-deep"}`}>{title}</h2>
        <p className="mt-1 text-[15px] leading-snug text-ink/80">{MESSAGE[order.status]}</p>
        {!failed && (
          <>
            <ol className="mt-5 flex gap-1.5" aria-label="Progress">
              {STEPS.map((s, i) => (
                <li
                  key={s.status}
                  aria-current={i === step ? "step" : undefined}
                  className={`h-2 flex-1 rounded-full ${
                    i < step || (i === step && order.status === "served")
                      ? "bg-brand"
                      : i === step
                        ? "animate-pulse bg-saffron"
                        : "bg-brand/15"
                  }`}
                />
              ))}
            </ol>
            <ol className="mt-1.5 flex gap-1.5 text-xs">
              {STEPS.map((s, i) => (
                <li key={s.status} className={`flex-1 ${i === step ? "font-semibold text-ink" : "text-muted"}`}>
                  {s.short}
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      {order.edited_by_waiter && (
        <div className="mt-3 rounded-2xl border-l-4 border-saffron bg-saffron-tint p-4 text-sm text-saffron-ink">
          <p className="font-semibold">Staff adjusted this order. Please check the items below.</p>
          {order.edits.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
              {order.edits.map((e, n) => (
                <li key={n}>{e.text}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <section className="mt-5 rounded-2xl border border-line bg-surface">
        <ul className="divide-y divide-line">
          {order.items.map((i, n) => (
            <li key={n} className="flex justify-between gap-4 px-4 py-3">
              <span className="min-w-0">
                <span className="font-display font-semibold">{i.quantity} ×</span> {i.name}
                {i.label && <span className="text-muted"> ({i.label})</span>}
                {i.note && <span className="block text-sm text-muted">{i.note}</span>}
              </span>
              <span className="font-display font-semibold">{formatMoney(i.quantity * i.price, currency)}</span>
            </li>
          ))}
        </ul>
        <div className="flex items-baseline justify-between border-t border-dashed border-line px-4 py-4">
          <span className="text-lg font-medium">Total</span>
          <span className="font-display text-2xl font-bold">{formatMoney(order.total, currency)}</span>
        </div>
      </section>
      {order.note && <p className="mt-3 text-sm text-muted">Your note: {order.note}</p>}

      {actionError && (
        <p role="alert" className="mt-3 rounded-xl bg-alert-tint p-3 text-sm text-nonveg">
          {actionError}
        </p>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        {backHref && (
          <Link href={backHref} className="flex h-12 items-center rounded-xl bg-brand px-5 font-semibold text-white active:bg-brand-deep">
            Back to the menu
          </Link>
        )}
        {order.can_cancel && (
          <button
            onClick={cancel}
            disabled={busy}
            className="h-12 rounded-xl border border-nonveg/40 px-5 font-medium text-nonveg disabled:opacity-40"
          >
            {busy ? "Cancelling…" : "Cancel order"}
          </button>
        )}
      </div>
    </main>
  );
}

export default function OrderPage() {
  return (
    <Suspense fallback={<main className="px-5 pt-8 text-muted">Loading…</main>}>
      <OrderView />
    </Suspense>
  );
}
