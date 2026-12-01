"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, formatMoney, publicFetch, type GuestOrder } from "@/lib/api";
import { rememberOrder, type CartLine } from "@/lib/cart";

function Step({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={label}
      onClick={onClick}
      className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-surface text-xl leading-none text-ink active:bg-brand-tint"
    >
      {children}
    </button>
  );
}

export default function CartSheet({
  slug,
  table,
  code,
  currency,
  isOpen,
  lines,
  total,
  setQuantity,
  clear,
  onClose,
}: {
  slug: string;
  table: string;
  code: string;
  currency: string;
  isOpen: boolean;
  lines: CartLine[];
  total: number;
  setQuantity: (variantId: string, quantity: number) => void;
  clear: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function place() {
    setBusy(true);
    setError(null);
    try {
      const order = await publicFetch<GuestOrder>(`/public/restaurants/${encodeURIComponent(slug)}/orders`, {
        method: "POST",
        body: JSON.stringify({
          table: Number(table),
          token: code,
          note: note.trim() || null,
          items: lines.map((l) => ({ variant_id: l.variantId, quantity: l.quantity })),
        }),
      });
      rememberOrder(slug, table, order.id);
      clear();
      router.push(`/order/${order.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-30 flex items-end bg-ink/50" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Your order"
        className="mx-auto max-h-[88vh] w-full max-w-xl animate-rise overflow-auto rounded-t-3xl bg-surface px-5 pb-6 pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line" aria-hidden />
        <div className="flex items-center justify-between">
          <h2 className="font-display text-2xl font-bold">Your order</h2>
          <button onClick={onClose} className="rounded-full px-3 py-1.5 text-sm font-medium text-brand">
            Close
          </button>
        </div>

        {lines.length === 0 ? (
          <p className="mt-6 pb-4 text-muted">Your order is empty. Add something from the menu.</p>
        ) : (
          <>
            <ul className="mt-2 divide-y divide-line">
              {lines.map((l) => (
                <li key={l.variantId} className="flex items-center justify-between gap-3 py-3.5">
                  <div className="min-w-0">
                    <p className="font-medium leading-snug">
                      {l.dishName}
                      {l.label && <span className="text-muted"> ({l.label})</span>}
                    </p>
                    <p className="font-display text-sm text-muted">{formatMoney(l.price, currency)} each</p>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <Step label={`One less ${l.dishName}`} onClick={() => setQuantity(l.variantId, l.quantity - 1)}>
                      −
                    </Step>
                    <span className="w-5 text-center font-display text-lg font-semibold">{l.quantity}</span>
                    <Step label={`One more ${l.dishName}`} onClick={() => setQuantity(l.variantId, l.quantity + 1)}>
                      +
                    </Step>
                  </div>
                </li>
              ))}
            </ul>

            <label className="mt-3 block text-sm font-medium">
              Anything staff should know?
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                rows={2}
                className="mt-1.5 w-full rounded-xl border border-line bg-paper p-3 text-base font-normal placeholder:text-muted/70"
                placeholder="For example: less spicy, no onions"
              />
            </label>

            <div className="mt-4 flex items-baseline justify-between border-t border-dashed border-line pt-4">
              <span className="text-lg font-medium">Total</span>
              <span className="font-display text-3xl font-bold">{formatMoney(total, currency)}</span>
            </div>
            <p className="mt-1 text-sm text-muted">You pay at the counter. Staff confirm your order first.</p>

            {!isOpen && (
              <p className="mt-3 rounded-xl bg-saffron-tint p-3 text-sm text-saffron-ink">
                This restaurant is not taking orders right now.
              </p>
            )}
            {error && (
              <p role="alert" className="mt-3 rounded-xl bg-alert-tint p-3 text-sm text-nonveg">
                {error}
              </p>
            )}

            <button
              onClick={place}
              disabled={busy || !isOpen}
              className="mt-4 h-14 w-full rounded-2xl bg-brand text-lg font-semibold text-white active:bg-brand-deep disabled:opacity-40"
            >
              {busy ? "Sending…" : "Place order"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
