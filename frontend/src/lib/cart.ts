"use client";

import { getStored, setStored, useStored } from "./stored";

export type CartLine = {
  variantId: string;
  dishName: string;
  label: string | null;
  price: number; // paise, for display only. The server uses its own prices.
  quantity: number;
};

export const MAX_PER_LINE = 50;
const EMPTY: CartLine[] = [];
const cartKey = (slug: string, table: string) => `cart:${slug}:${table}`;
const ordersKey = (slug: string, table: string) => `orders:${slug}:${table}`;
const EMPTY_IDS: string[] = [];

export function useCart(slug: string, table: string) {
  const key = cartKey(slug, table);
  const lines = useStored(key, EMPTY);

  const save = (next: CartLine[]) => setStored(key, next.length ? next : null);

  return {
    lines,
    count: lines.reduce((n, l) => n + l.quantity, 0),
    total: lines.reduce((n, l) => n + l.quantity * l.price, 0),
    add(line: Omit<CartLine, "quantity">) {
      const current = getStored(key, EMPTY);
      const hit = current.find((l) => l.variantId === line.variantId);
      if (hit) {
        save(current.map((l) => (l === hit ? { ...l, quantity: Math.min(MAX_PER_LINE, l.quantity + 1) } : l)));
      } else {
        save([...current, { ...line, quantity: 1 }]);
      }
    },
    setQuantity(variantId: string, quantity: number) {
      const current = getStored(key, EMPTY);
      save(
        quantity <= 0
          ? current.filter((l) => l.variantId !== variantId)
          : current.map((l) => (l.variantId === variantId ? { ...l, quantity: Math.min(MAX_PER_LINE, quantity) } : l)),
      );
    },
    clear: () => save([]),
  };
}

/** Ids of orders this guest placed from this table in this tab. */
export function useMyOrders(slug: string, table: string): string[] {
  return useStored(ordersKey(slug, table), EMPTY_IDS);
}

export function rememberOrder(slug: string, table: string, orderId: string) {
  const key = ordersKey(slug, table);
  setStored(key, [...getStored(key, EMPTY_IDS), orderId]);
}
