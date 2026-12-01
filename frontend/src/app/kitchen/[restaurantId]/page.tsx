"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useStaffOrders, type Move } from "@/lib/useStaffOrders";
import type { StaffOrder } from "@/lib/api";

const KITCHEN_ROLES = ["kitchen", "owner"] as const;

function minutesSince(iso: string | null, fallback: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(iso ?? fallback).getTime()) / 60000));
}

function waitTone(mins: number): string {
  if (mins >= 20) return "border-red-500 bg-red-50";
  if (mins >= 10) return "border-amber-400 bg-amber-50";
  return "bg-white";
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
  return (
    <li className={`rounded-lg border-2 p-3 ${cooking ? "border-blue-500 bg-blue-50" : waitTone(mins)}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-lg font-bold">
          #{order.order_number} · Table {order.table}
        </h3>
        <span className="text-sm text-gray-600">
          {cooking ? "Cooking · " : "Waiting "}
          {mins} min
        </span>
      </div>
      <ul className="mt-2 space-y-1 text-base">
        {order.items.map((i, n) => (
          <li key={n}>
            <strong className="mr-1 text-lg">{i.quantity} ×</strong>
            {i.name}
            {i.label && <span className="text-gray-600"> ({i.label})</span>}
            {i.note && <span className="block pl-7 text-sm font-medium text-red-700">⚠ {i.note}</span>}
          </li>
        ))}
      </ul>
      {order.note && <p className="mt-2 rounded bg-white/80 p-2 text-sm font-medium italic text-red-700">“{order.note}”</p>}
      <button
        disabled={busy}
        onClick={() => onMove(order, cooking ? "ready" : "preparing")}
        className={`mt-3 w-full rounded-lg py-3 text-base font-semibold text-white disabled:opacity-40 ${cooking ? "bg-green-700" : "bg-blue-700"}`}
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

  if (!configured) return <main className="p-6 text-red-700">Login is not set up on this site yet.</main>;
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

  return (
    <main className="mx-auto max-w-2xl p-4 pb-16">
      <header className="flex items-center justify-between gap-3">
        <div>
          <Link href="/dashboard" className="text-sm text-gray-500 underline">
            Dashboard
          </Link>
          <h1 className="text-xl font-bold">{name}: kitchen</h1>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${live ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-600"}`}>
          {live ? "Live" : "Refreshing every 15 s"}
        </span>
      </header>

      <div className="mt-4 flex gap-2" role="tablist">
        {(["queue", "batch"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-full border px-4 py-1.5 text-sm ${tab === t ? "bg-black text-white" : "bg-white"}`}
          >
            {t === "queue" ? `Queue (${active.length})` : "Batch view"}
          </button>
        ))}
      </div>

      {error && <p className="mt-3 rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {tab === "queue" ? (
        <>
          {active.length === 0 ? (
            <p className="mt-6 text-gray-400">Nothing to cook right now. New accepted orders appear here by themselves.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {active.map((o) => (
                <Ticket key={o.id} order={o} now={now} busy={busyId === o.id} onMove={move} />
              ))}
            </ul>
          )}

          <section className="mt-8">
            <h2 className="text-lg font-semibold">
              Ready, waiting for the waiter <span className="text-sm font-normal text-gray-500">({ready.length})</span>
            </h2>
            {ready.length === 0 ? (
              <p className="mt-1 text-sm text-gray-400">Nothing here.</p>
            ) : (
              <ul className="mt-2 divide-y rounded border bg-white text-sm">
                {ready.map((o) => (
                  <li key={o.id} className="p-2">
                    #{o.order_number} · Table {o.table}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : (
        <section className="mt-4">
          <p className="text-sm text-gray-500">Everything accepted or being prepared, added up, so you can cook in batches.</p>
          {batch.length === 0 ? (
            <p className="mt-4 text-gray-400">Nothing to cook right now.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {batch.map((b) => (
                <li key={b.key} className="rounded-lg border bg-white p-3">
                  <p className="text-lg font-semibold">
                    <span className="mr-2 rounded bg-black px-2 py-0.5 text-white">{b.total}</span>
                    {b.name}
                    {b.label && <span className="font-normal text-gray-600"> ({b.label})</span>}
                  </p>
                  <p className="mt-1 text-sm text-gray-600">
                    {b.from.map((f, n) => (
                      <span key={n} className="mr-3 inline-block">
                        #{f.number} × {f.qty}
                        {f.note && <span className="text-red-700"> ⚠ {f.note}</span>}
                      </span>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}

export default function KitchenPage() {
  return (
    <Suspense fallback={<main className="p-6 text-gray-500">Loading…</main>}>
      <KitchenView />
    </Suspense>
  );
}
