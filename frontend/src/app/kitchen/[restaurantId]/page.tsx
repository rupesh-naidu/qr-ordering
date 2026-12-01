"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { useStaffOrders, type Move } from "@/lib/useStaffOrders";
import Plate from "@/components/Plate";
import StaffBar, { ScreenMessage } from "@/components/StaffBar";
import type { StaffOrder } from "@/lib/api";

const KITCHEN_ROLES = ["kitchen", "owner"] as const;

function minutesSince(iso: string | null, fallback: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(iso ?? fallback).getTime()) / 60000));
}

function Ticket({
  order,
  now,
  busy,
  onMove,
}: {
  order: StaffOrder;
  now: number;
  busy: boolean;
  onMove: (o: StaffOrder, to: Move) => void;
}) {
  const mins = minutesSince(order.accepted_at, order.created_at, now);
  const cooking = order.status === "preparing";
  const overdue = mins >= 20;
  const slow = mins >= 10;
  const stripe = cooking ? "border-l-brand" : overdue ? "border-l-nonveg" : "border-l-saffron";
  return (
    <li className={`flex flex-col rounded-2xl border border-l-8 border-line bg-surface p-4 ${stripe}`}>
      <div className="flex items-start gap-3">
        <Plate number={order.table} />
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-2xl font-bold leading-tight">#{order.order_number}</h3>
          <p className={`text-sm font-medium ${cooking ? "text-brand" : overdue ? "text-nonveg" : slow ? "text-saffron-ink" : "text-muted"}`}>
            {cooking ? "Cooking" : "Waiting"} {mins} min
          </p>
        </div>
      </div>
      <ul className="mt-4 flex-1 space-y-2 text-lg">
        {order.items.map((i, n) => (
          <li key={n} className="leading-snug">
            <span className="mr-2 font-display text-xl font-bold">{i.quantity} ×</span>
            {i.name}
            {i.label && <span className="text-muted"> ({i.label})</span>}
            {i.note && (
              <span className="mt-0.5 block pl-9 text-base font-semibold text-nonveg">
                <span aria-hidden>⚠ </span>
                {i.note}
              </span>
            )}
          </li>
        ))}
      </ul>
      {order.note && <p className="mt-3 rounded-xl bg-alert-tint p-3 font-medium italic text-nonveg">“{order.note}”</p>}
      <button
        disabled={busy}
        onClick={() => onMove(order, cooking ? "ready" : "preparing")}
        className={`btn btn-lg mt-4 h-14 w-full text-lg ${cooking ? "btn-dark" : "btn-primary"}`}
      >
        {cooking ? "Mark ready" : "Start preparing"}
      </button>
    </li>
  );
}

type Batch = { key: string; name: string; label: string | null; total: number; from: { number: number; qty: number; note: string | null }[] };

function buildBatch(orders: StaffOrder[]): Batch[] {
  const map = new Map<string, Batch>();
  for (const o of orders) {
    for (const i of o.items) {
      const key = `${i.name}|${i.label ?? ""}`;
      const row = map.get(key) ?? { key, name: i.name, label: i.label, total: 0, from: [] };
      row.total += i.quantity;
      row.from.push({ number: o.order_number, qty: i.quantity, note: i.note });
      map.set(key, row);
    }
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

function KitchenView() {
  const { restaurantId } = useParams<{ restaurantId: string }>();
  const { configured, role, name, data, error, denied, live, busyId, now, move, by } = useStaffOrders(restaurantId, KITCHEN_ROLES);
  const [tab, setTab] = useState<"queue" | "batch">("queue");

  // First in, first out: the order that was accepted earliest comes first.
  const active = by("accepted", "preparing").sort(
    (a, b) => new Date(a.accepted_at ?? a.created_at).getTime() - new Date(b.accepted_at ?? b.created_at).getTime(),
  );
  const toStart = by("accepted").length;
  const ready = by("ready");
  const batch = useMemo(() => buildBatch(active), [active]);

  useEffect(() => {
    document.title = toStart > 0 ? `(${toStart}) Kitchen` : "Kitchen";
  }, [toStart]);

  if (!configured) return <ScreenMessage title="Login is not set up" body="The Supabase settings are missing on this site." />;
  if (denied) return <ScreenMessage title="You do not have access to this screen." backToDashboard />;
  if (!role || !data) {
    return (
      <ScreenMessage
        title={error ? "Could not load orders" : "Loading orders…"}
        body={error ?? "The free server can take up to a minute to wake after a quiet spell."}
      />
    );
  }

  return (
    <>
      <StaffBar title={name} screen="Kitchen" live={live} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-5">
        <div className="inline-flex rounded-xl bg-line/70 p-1" role="tablist">
          {(["queue", "batch"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`rounded-lg px-5 py-2 text-sm font-semibold ${tab === t ? "bg-surface shadow-sm" : "text-muted"}`}
            >
              {t === "queue" ? `Queue (${active.length})` : "Batch view"}
            </button>
          ))}
        </div>

        {error && <p className="alert alert-error mt-4">{error}</p>}

        {tab === "queue" ? (
          <>
            {active.length === 0 ? (
              <p className="mt-6 rounded-2xl border border-dashed border-line p-8 text-center text-muted">
                Nothing to cook right now. Accepted orders appear here by themselves.
              </p>
            ) : (
              <ul className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {active.map((o) => (
                  <Ticket key={o.id} order={o} now={now} busy={busyId === o.id} onMove={move} />
                ))}
              </ul>
            )}

            <section className="mt-10">
              <h2 className="flex items-center gap-2 font-display text-lg font-bold">
                Ready, waiting for the waiter <span className="chip bg-line text-muted">{ready.length}</span>
              </h2>
              {ready.length === 0 ? (
                <p className="mt-2 text-sm text-muted">Nothing here.</p>
              ) : (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {ready.map((o) => (
                    <li key={o.id} className="flex items-center gap-2 rounded-xl border border-line bg-surface py-1.5 pl-1.5 pr-3">
                      <Plate number={o.table} size="sm" />
                      <span className="font-display font-semibold">#{o.order_number}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : (
          <section className="mt-5">
            <p className="text-sm text-muted">Everything accepted or being prepared, added up, so you can cook in batches.</p>
            {batch.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-dashed border-line p-8 text-center text-muted">Nothing to cook right now.</p>
            ) : (
              <ul className="mt-4 grid gap-3 md:grid-cols-2">
                {batch.map((b) => (
                  <li key={b.key} className="flex gap-4 rounded-2xl border border-line bg-surface p-4">
                    <span className="flex h-14 min-w-14 items-center justify-center rounded-xl bg-ink px-2 font-display text-3xl font-bold text-white">
                      {b.total}
                    </span>
                    <div className="min-w-0">
                      <p className="text-lg font-semibold leading-snug">
                        {b.name}
                        {b.label && <span className="font-normal text-muted"> ({b.label})</span>}
                      </p>
                      <p className="mt-1 text-sm text-muted">
                        {b.from.map((f, n) => (
                          <span key={n} className="mr-3 inline-block">
                            #{f.number} × {f.qty}
                            {f.note && <span className="font-medium text-nonveg"> ⚠ {f.note}</span>}
                          </span>
                        ))}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>
    </>
  );
}

export default function KitchenPage() {
  return (
    <Suspense fallback={<main className="p-6 text-muted">Loading…</main>}>
      <KitchenView />
    </Suspense>
  );
}
