"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, formatMoney, publicFetch, type GuestOrder } from "@/lib/api";
import { rememberOrder, type CartLine } from "@/lib/cart";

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
    <div className="fixed inset-0 z-30 flex items-end bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Your order"
        className="mx-auto max-h-[85vh] w-full max-w-xl overflow-auto rounded-t-2xl bg-white p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Your order</h2>
          <button onClick={onClose} className="rounded border px-3 py-1 text-sm">
            Close
          </button>
        </div>

        {lines.length === 0 ? (
          <p className="mt-4 text-gray-500">Your order is empty. Add something from the menu.</p>
        ) : (
          <>
            <ul className="mt-3 divide-y">
              {lines.map((l) => (
                <li key={l.variantId} className="flex items-center justify-between gap-3 py-2">
                  <div className="text-sm">
                    <p className="font-medium">
                      {l.dishName}
                      {l.label && <span className="text-gray-500"> ({l.label})</span>}
                    </p>
                    <p className="text-gray-500">{formatMoney(l.price, currency)} each</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      aria-label={`One less ${l.dishName}`}
                      onClick={() => setQuantity(l.variantId, l.quantity - 1)}
                      className="h-8 w-8 rounded-full border text-lg leading-none"
                    >
                      −
                    </button>
                    <span className="w-6 text-center text-sm">{l.quantity}</span>
                    <button
                      aria-label={`One more ${l.dishName}`}
                      onClick={() => setQuantity(l.variantId, l.quantity + 1)}
                      className="h-8 w-8 rounded-full border text-lg leading-none"
                    >
                      +
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <label className="mt-3 block text-sm">
              Anything staff should know? (optional)
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                rows={2}
                className="mt-1 w-full rounded border p-2 text-sm"
                placeholder="For example: less spicy, no onions"
              />
            </label>

            <p className="mt-3 flex justify-between font-semibold">
              <span>Total</span>
              <span>{formatMoney(total, currency)}</span>
            </p>
            <p className="mt-1 text-xs text-gray-500">You pay at the counter. Staff confirm your order first.</p>

            {!isOpen && (
              <p className="mt-3 rounded bg-amber-50 p-3 text-sm text-amber-900">
                This restaurant is not taking orders right now.
              </p>
            )}
            {error && <p className="mt-3 rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}

            <button
              onClick={place}
              disabled={busy || !isOpen}
              className="mt-3 w-full rounded-lg bg-black py-3 font-medium text-white disabled:opacity-40"
            >
              {busy ? "Sending…" : "Place order"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
