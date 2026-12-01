"use client";

import { useEffect, useMemo, useState } from "react";
import { apiFetch, ApiError, formatMoney, type Orderable, type StaffOrder } from "@/lib/api";

type Line = { variantId: string; name: string; label: string | null; price: number; quantity: number; note: string | null };

export default function OrderEditor({
  order,
  restaurantId,
  token,
  currency,
  onClose,
  onChanged,
}: {
  order: StaffOrder;
  restaurantId: string;
  token: string;
  currency: string;
  onClose: () => void;
  onChanged: () => void; // ask the screen to reload its list
}) {
  const original = useMemo<Line[]>(
    () =>
      order.items.map((i) => ({
        variantId: i.variant_id, name: i.name, label: i.label, price: i.price, quantity: i.quantity, note: i.note,
      })),
    [order],
  );
  const [lines, setLines] = useState<Line[]>(original);
  const [menu, setMenu] = useState<Orderable["items"] | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<Orderable>(`/restaurants/${restaurantId}/orderable`, token)
      .then((d) => !cancelled && setMenu(d.items))
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Could not load the menu."));
    return () => {
      cancelled = true;
    };
  }, [restaurantId, token]);

  const key = (l: Line) => `${l.variantId}|${l.note ?? ""}`;
  const dirty =
    lines.length !== original.length ||
    lines.some((l) => original.find((o) => key(o) === key(l))?.quantity !== l.quantity);
  const total = lines.reduce((n, l) => n + l.price * l.quantity, 0);

  function setQty(l: Line, quantity: number) {
    if (quantity <= 0) {
      if (lines.length === 1) {
        setError("An order needs at least one item. To remove everything, close this and decline the order.");
        return;
      }
      setLines(lines.filter((x) => x !== l));
    } else {
      setLines(lines.map((x) => (x === l ? { ...x, quantity: Math.min(50, quantity) } : x)));
    }
  }

  function add() {
    const item = menu?.find((m) => m.variant_id === pick);
    if (!item) return;
    setError(null);
    const hit = lines.find((l) => l.variantId === item.variant_id && l.note === null);
    if (hit) setQty(hit, hit.quantity + 1);
    else setLines([...lines, { variantId: item.variant_id, name: item.dish, label: item.label, price: item.price, quantity: 1, note: null }]);
    setPick("");
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/restaurants/${restaurantId}/orders/${order.id}/items`, token, {
        method: "PUT",
        body: JSON.stringify({ items: lines.map((l) => ({ variant_id: l.variantId, quantity: l.quantity, note: l.note })) }),
      });
      onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
      onChanged(); // the order may have changed under us: refresh the list behind this window
      setBusy(false);
    }
  }

  const categories = [...new Set((menu ?? []).map((m) => m.category))];

  return (
    <div className="fixed inset-0 z-30 flex items-end bg-ink/50 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Edit order"
        className="mx-auto max-h-[90vh] w-full max-w-lg overflow-auto animate-rise rounded-t-3xl bg-surface p-5 sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-bold">
            Edit order #{order.order_number} · Table {order.table}
          </h2>
          <button onClick={onClose} className="rounded-full px-3 py-1.5 text-sm font-medium text-brand">
            Close
          </button>
        </div>
        <p className="mt-1 text-sm text-muted">The guest will see what you changed.</p>

        <ul className="mt-3 divide-y divide-line">
          {lines.map((l) => (
            <li key={key(l)} className="flex items-center justify-between gap-3 py-3">
              <div className="text-sm">
                <p className="font-medium">
                  {l.name}
                  {l.label && <span className="text-muted"> ({l.label})</span>}
                </p>
                <p className="text-muted">
                  {formatMoney(l.price, currency)} each{l.note && ` · ${l.note}`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button aria-label={`One less ${l.name}`} onClick={() => setQty(l, l.quantity - 1)} className="h-9 w-9 rounded-full border border-line bg-surface text-lg leading-none">
                  −
                </button>
                <span className="w-6 text-center font-display text-lg font-semibold">{l.quantity}</span>
                <button aria-label={`One more ${l.name}`} onClick={() => setQty(l, l.quantity + 1)} className="h-9 w-9 rounded-full border border-line bg-surface text-lg leading-none">
                  +
                </button>
                <button aria-label={`Remove ${l.name}`} onClick={() => setQty(l, 0)} className="ml-1 text-sm font-medium text-nonveg underline underline-offset-2">
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>

        <div className="mt-3 flex gap-2">
          <select
            value={pick}
            onChange={(e) => setPick(e.target.value)}
            aria-label="Add an item"
            className="field min-w-0 flex-1"
            disabled={!menu}
          >
            <option value="">{menu ? "Add an item…" : "Loading menu…"}</option>
            {categories.map((c) => (
              <optgroup key={c} label={c}>
                {menu!
                  .filter((m) => m.category === c)
                  .map((m) => (
                    <option key={m.variant_id} value={m.variant_id}>
                      {m.dish}
                      {m.label ? ` (${m.label})` : ""} – {formatMoney(m.price, currency)}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <button onClick={add} disabled={!pick} className="btn btn-secondary h-11">
            Add
          </button>
        </div>

        <p className="mt-4 flex items-baseline justify-between border-t border-dashed border-line pt-4 text-lg font-medium">
          <span>New total</span>
          <span className="font-display text-2xl font-bold">{formatMoney(total, currency)}</span>
        </p>
        {error && <p className="alert alert-error mt-3">{error}</p>}

        <button
          onClick={save}
          disabled={!dirty || busy}
          className="btn btn-primary btn-lg mt-4 w-full"
        >
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>
    </div>
  );
}
