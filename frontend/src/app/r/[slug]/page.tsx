"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { publicFetch, ApiError, formatMoney, type GuestDish, type GuestMenu } from "@/lib/api";
import { useCart, useMyOrders } from "@/lib/cart";
import { setStored } from "@/lib/stored";
import CartSheet from "@/components/CartSheet";
import MenuBot from "@/components/MenuBot";

const VEG_TAGS = ["vegetarian", "veg"];

function allergenText(a: string[] | null): { text: string; unknown: boolean } {
  if (a === null) return { text: "Allergens not listed. Please ask staff.", unknown: true };
  if (a.length === 0) return { text: "No common allergens declared", unknown: false };
  return { text: `Contains: ${a.join(", ")}`, unknown: false };
}

function DishCard({
  dish,
  currency,
  inCart,
  onAdd,
  canOrder,
}: {
  dish: GuestDish;
  currency: string;
  inCart: (variantId: string) => number;
  onAdd: (variant: GuestDish["variants"][number]) => void;
  canOrder: boolean;
}) {
  const allergens = allergenText(dish.allergens);
  return (
    <li className="rounded-lg border bg-white p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">
            {dish.name}
            {dish.is_bestseller && (
              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">Bestseller</span>
            )}
          </h3>
          {dish.description && <p className="mt-0.5 text-sm text-gray-600">{dish.description}</p>}
          {dish.tags.length > 0 && (
            <p className="mt-1 flex flex-wrap gap-1">
              {dish.tags.map((t) => (
                <span key={t} className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">
                  {t}
                </span>
              ))}
            </p>
          )}
          <p className={`mt-1 text-xs ${allergens.unknown ? "text-amber-700" : "text-gray-500"}`}>{allergens.text}</p>
        </div>
        <ul className="shrink-0 space-y-1.5 text-right text-sm">
          {dish.variants.map((v) => (
            <li key={v.id} className="flex items-center justify-end gap-2">
              {v.label && <span className="text-gray-500">{v.label}</span>}
              <span className="font-medium">{formatMoney(v.price, currency)}</span>
              <button
                onClick={() => onAdd(v)}
                disabled={!canOrder}
                aria-label={`Add ${dish.name}${v.label ? ` (${v.label})` : ""}`}
                className="rounded-full border border-black px-3 py-0.5 text-xs font-medium disabled:opacity-30"
              >
                {inCart(v.id) > 0 ? `Add · ${inCart(v.id)}` : "Add"}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </li>
  );
}

function GuestMenuView() {
  const { slug } = useParams<{ slug: string }>();
  const query = useSearchParams();
  const table = query.get("table");
  const code = query.get("t");

  const [menu, setMenu] = useState<GuestMenu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [search, setSearch] = useState("");
  const [vegOnly, setVegOnly] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const cart = useCart(slug, table ?? "");
  const myOrders = useMyOrders(slug, table ?? "");

  useEffect(() => {
    if (!table || !code) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => setSlow(true), 4000);
    publicFetch<GuestMenu>(
      `/public/restaurants/${encodeURIComponent(slug)}/menu?table=${encodeURIComponent(table)}&t=${encodeURIComponent(code)}`,
      { signal: ctl.signal },
    )
      .then((data) => {
        setMenu(data);
        // Lets the order page link back here. It lives only until the tab is closed.
        setStored("table-session", { slug, table, code });
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof ApiError ? err.message : "Something went wrong.");
      })
      .finally(() => {
        clearTimeout(timer);
        setSlow(false);
      });
    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, [slug, table, code]);

  const hasVeg = useMemo(
    () => menu?.categories.some((c) => c.dishes.some((d) => d.tags.some((t) => VEG_TAGS.includes(t)))) ?? false,
    [menu],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (menu?.categories ?? [])
      .map((c) => ({
        ...c,
        dishes: c.dishes.filter(
          (d) =>
            (!vegOnly || d.tags.some((t) => VEG_TAGS.includes(t))) &&
            (!q || d.name.toLowerCase().includes(q) || (d.description ?? "").toLowerCase().includes(q)),
        ),
      }))
      .filter((c) => c.dishes.length > 0);
  }, [menu, search, vegOnly]);

  if (!table || !code) {
    return (
      <main className="mx-auto max-w-md p-6">
        <p className="rounded bg-amber-50 p-4 text-amber-900">
          Please scan the QR code on your table to see the menu.
        </p>
      </main>
    );
  }

  if (error) {
    return (
      <main className="mx-auto max-w-md p-6">
        <p className="rounded bg-red-50 p-4 text-red-800">{error}</p>
      </main>
    );
  }

  if (!menu) {
    return (
      <main className="mx-auto max-w-md p-6 text-gray-500">
        {slow ? "Waking up the server. This can take up to a minute after a quiet spell…" : "Loading the menu…"}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-xl pb-24">
      <header className="border-b bg-white p-4">
        <h1 className="text-xl font-bold">{menu.restaurant.name}</h1>
        <div className="flex items-center justify-between">
          <p className="text-sm text-gray-500">Table {menu.table}</p>
          {myOrders.length > 0 && (
            <Link href={`/order/${myOrders[myOrders.length - 1]}`} className="text-sm underline">
              My orders ({myOrders.length})
            </Link>
          )}
        </div>
      </header>

      {!menu.restaurant.is_open && (
        <p className="m-4 rounded bg-amber-50 p-3 text-sm text-amber-900">
          This restaurant is not taking orders right now. You can still look at the menu.
        </p>
      )}

      <div className="sticky top-0 z-10 space-y-2 border-b bg-gray-50 p-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search the menu"
          aria-label="Search the menu"
          className="w-full rounded border px-3 py-2 text-sm"
        />
        <div className="flex gap-2 overflow-x-auto">
          {hasVeg && (
            <button
              onClick={() => setVegOnly((v) => !v)}
              aria-pressed={vegOnly}
              className={`shrink-0 rounded-full border px-3 py-1 text-sm ${vegOnly ? "bg-green-700 text-white" : "bg-white"}`}
            >
              Vegetarian
            </button>
          )}
          {shown.map((c) => (
            <a key={c.name} href={`#cat-${encodeURIComponent(c.name)}`} className="shrink-0 rounded-full border bg-white px-3 py-1 text-sm">
              {c.name}
            </a>
          ))}
        </div>
      </div>

      <div className="space-y-6 p-4">
        {shown.length === 0 && <p className="text-gray-500">Nothing matches that. Try a different word.</p>}
        {shown.map((c) => (
          <section key={c.name} id={`cat-${encodeURIComponent(c.name)}`} className="scroll-mt-28">
            <h2 className="mb-2 text-lg font-semibold">{c.name}</h2>
            <ul className="space-y-2">
              {c.dishes.map((d) => (
                <DishCard
                  key={d.id}
                  dish={d}
                  currency={menu.restaurant.currency}
                  canOrder={menu.restaurant.is_open}
                  inCart={(id) => cart.lines.find((l) => l.variantId === id)?.quantity ?? 0}
                  onAdd={(v) => cart.add({ variantId: v.id, dishName: d.name, label: v.label, price: v.price })}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <MenuBot slug={slug} table={table} code={code} />

      {cart.count > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 p-3">
          <button
            onClick={() => setCartOpen(true)}
            className="mx-auto flex w-full max-w-xl items-center justify-between rounded-xl bg-black px-4 py-3 text-white shadow-lg"
          >
            <span>
              View order · {cart.count} {cart.count === 1 ? "item" : "items"}
            </span>
            <span className="font-semibold">{formatMoney(cart.total, menu.restaurant.currency)}</span>
          </button>
        </div>
      )}

      {cartOpen && (
        <CartSheet
          slug={slug}
          table={table}
          code={code}
          currency={menu.restaurant.currency}
          isOpen={menu.restaurant.is_open}
          lines={cart.lines}
          total={cart.total}
          setQuantity={cart.setQuantity}
          clear={() => {
            cart.clear();
            setCartOpen(false);
          }}
          onClose={() => setCartOpen(false)}
        />
      )}
    </main>
  );
}

export default function GuestPage() {
  return (
    <Suspense fallback={<main className="p-6 text-gray-500">Loading…</main>}>
      <GuestMenuView />
    </Suspense>
  );
}
