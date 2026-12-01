"use client";

import { Suspense, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { useStaffOrders, type Move } from "@/lib/useStaffOrders";
import OrderEditor from "@/components/OrderEditor";
import Plate from "@/components/Plate";
import StaffBar, { ScreenMessage } from "@/components/StaffBar";
import { formatMoney, type StaffOrder } from "@/lib/api";

function minutesAgo(iso: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
}

function ago(mins: number): string {
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min ago`;
}

const STRIPE: Record<string, string> = {
  placed: "border-l-saffron",
  accepted: "border-l-brand",
  preparing: "border-l-brand",
  ready: "border-l-ink",
};

function OrderCard({
  order,
  currency,
  now,
  busyId,
  onMove,
  onEdit,
}: {
  order: StaffOrder;
  currency: string;
  now: number;
  busyId: string | null;
  onMove: (o: StaffOrder, to: Move) => void;
  onEdit: (o: StaffOrder) => void;
}) {
  const busy = busyId === order.id;
  const mins = minutesAgo(order.created_at, now);
  const late = order.status === "placed" && mins >= 5;
  return (
    <li className={`rounded-2xl border border-l-[6px] border-line bg-surface p-4 ${STRIPE[order.status] ?? ""}`}>
      <div className="flex items-start gap-3">
        <Plate number={order.table} size="sm" />
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-xl font-bold leading-tight">#{order.order_number}</h3>
          <p className={`text-sm ${late ? "font-semibold text-nonveg" : "text-muted"}`}>{ago(mins)}</p>
        </div>
        <p className="font-display text-lg font-semibold">{formatMoney(order.total, currency)}</p>
      </div>

      <ul className="mt-3 space-y-1">
        {order.items.map((i, n) => (
          <li key={n} className="leading-snug">
            <span className="mr-1.5 font-display font-bold">{i.quantity} ×</span>
            {i.name}
            {i.label && <span className="text-muted"> ({i.label})</span>}
            {i.note && <span className="block pl-7 text-sm font-medium text-saffron-ink">{i.note}</span>}
          </li>
        ))}
      </ul>
      {order.note && <p className="mt-3 rounded-xl bg-saffron-tint p-3 text-sm italic text-saffron-ink">“{order.note}”</p>}
      {order.edited_by_waiter && <p className="mt-2 text-xs font-medium text-saffron-ink">Edited by staff</p>}

      {order.status === "placed" && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button disabled={busy} onClick={() => onMove(order, "accepted")} className="btn btn-primary btn-lg flex-1">
            Accept
          </button>
          <button disabled={busy} onClick={() => onEdit(order)} className="btn btn-secondary btn-lg">
            Edit items
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Decline order #${order.order_number}?`)) onMove(order, "declined");
            }}
            className="btn btn-danger btn-lg"
          >
            Decline
          </button>
        </div>
      )}
      {order.status === "ready" && (
        <button disabled={busy} onClick={() => onMove(order, "served")} className="btn btn-dark btn-lg mt-4 w-full">
          Mark served
        </button>
      )}
      {(order.status === "accepted" || order.status === "preparing") && (
        <p className="mt-3 text-sm font-medium text-brand">
          {order.status === "accepted" ? "Waiting for the kitchen" : "Being prepared"}
        </p>
      )}
    </li>
  );
}

function Column({
  title,
  hint,
  orders,
  ...rest
}: { title: string; hint?: string; orders: StaffOrder[] } & Omit<React.ComponentProps<typeof OrderCard>, "order">) {
  return (
    <section>
      <h2 className="flex items-center gap-2 font-display text-lg font-bold">
        {title}
        <span className="chip bg-line text-muted">{orders.length}</span>
      </h2>
      {orders.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-dashed border-line p-5 text-sm text-muted">{hint ?? "Nothing here."}</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {orders.map((o) => (
            <OrderCard key={o.id} order={o} {...rest} />
          ))}
        </ul>
      )}
    </section>
  );
}

const WAITER_ROLES = ["waiter", "owner"] as const;

function WaiterView() {
  const { restaurantId } = useParams<{ restaurantId: string }>();
  const { configured, token, role, name, data, error, denied, live, busyId, now, reload, move, by } = useStaffOrders(
    restaurantId,
    WAITER_ROLES,
  );
  const [editingId, setEditingId] = useState<string | null>(null);

  const waiting = by("placed").length;
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) New orders` : "Waiter";
  }, [waiting]);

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

  const common = { currency: data.currency, now, busyId, onMove: move, onEdit: (o: StaffOrder) => setEditingId(o.id) };
  const editing = data.orders.find((o) => o.id === editingId);
  const finished = by("served", "declined", "cancelled");

  return (
    <>
      <StaffBar title={name} screen="Orders" live={live} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-5">
        {error && <p className="alert alert-error mb-4">{error}</p>}

        <div className="grid gap-8 lg:grid-cols-3 lg:items-start">
          <Column title="New orders" hint="No new orders. They appear here by themselves." orders={by("placed")} {...common} />
          <Column title="In the kitchen" hint="Accepted orders wait here until they are cooked." orders={by("accepted", "preparing")} {...common} />
          <Column title="Ready to serve" hint="Cooked orders appear here for you to serve." orders={by("ready")} {...common} />
        </div>

        <details className="mt-10 rounded-2xl border border-line bg-surface">
          <summary className="cursor-pointer px-5 py-4 font-display text-lg font-bold">
            Finished <span className="chip ml-1 bg-line text-muted">{finished.length}</span>
          </summary>
          <ul className="divide-y divide-line border-t border-line text-sm">
            {[...finished].reverse().map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 px-5 py-3">
                <span className="flex items-center gap-3">
                  <Plate number={o.table} size="sm" />
                  <span>
                    <span className="font-display font-semibold">#{o.order_number}</span>{" "}
                    <span className="text-muted">{formatMoney(o.total, data.currency)}</span>
                  </span>
                </span>
                <span className={`chip ${o.status === "served" ? "bg-line text-muted" : "bg-alert-tint text-nonveg"}`}>{o.status}</span>
              </li>
            ))}
          </ul>
        </details>
      </main>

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
    </>
  );
}

export default function WaiterPage() {
  return (
    <Suspense fallback={<main className="p-6 text-muted">Loading…</main>}>
      <WaiterView />
    </Suspense>
  );
}
