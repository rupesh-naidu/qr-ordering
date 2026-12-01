"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { publicFetch, ApiError, formatMoney, type GuestDish, type GuestMenu } from "@/lib/api";
import { useCart, useMyOrders } from "@/lib/cart";
import { setStored } from "@/lib/stored";
import CartSheet from "@/components/CartSheet";
import Plate from "@/components/Plate";
import VegMark, { dietOf } from "@/components/VegMark";

type Variant = GuestDish["variants"][number];

function allergenNote(a: string[] | null): { text: string; unknown: boolean } {
  if (a === null) return { text: "Allergens not listed. Please ask staff.", unknown: true };
  if (a.length === 0) return { text: "No common allergens declared", unknown: false };
  return { text: `Contains ${a.join(", ")}`, unknown: false };
}

/** One size of one dish: a price button that turns into a quantity stepper once it is in the order. */
function SizeControl({
  dish,
  variant,
  currency,
  quantity,
  canOrder,
  onAdd,
  onSet,
}: {
  dish: string;
  variant: Variant;
  currency: string;
  quantity: number;
  canOrder: boolean;
  onAdd: () => void;
  onSet: (q: number) => void;
}) {
  const name = `${dish}${variant.label ? ` (${variant.label})` : ""}`;
  const price = (
    <span className="whitespace-nowrap">
      {variant.label && <span className="mr-1.5 font-sans text-sm font-normal opacity-70">{variant.label}</span>}
      <span className="font-display text-base font-semibold">{formatMoney(variant.price, currency)}</span>
    </span>
  );

  if (quantity === 0) {
    return (
      <button
        onClick={onAdd}
        disabled={!canOrder}
        aria-label={`Add ${name}`}
        className="flex h-11 items-center gap-3 rounded-xl border border-brand/35 bg-surface pl-3.5 pr-3 text-brand active:bg-brand-tint disabled:opacity-35"
      >
        {price}
        <span aria-hidden className="text-xl font-light leading-none">
          +
        </span>
      </button>
    );
  }

  return (
    <div className="flex h-11 items-center gap-1 rounded-xl bg-brand pl-3.5 pr-1 text-white">
      {price}
      <button
        aria-label={`One less ${name}`}
        onClick={() => onSet(quantity - 1)}
        className="flex h-9 w-8 items-center justify-center text-xl leading-none"
      >
        −
      </button>
      <span aria-live="polite" className="w-4 text-center font-display text-base font-bold">
        {quantity}
      </span>
      <button
        aria-label={`One more ${name}`}
        onClick={() => onSet(quantity + 1)}
        className="flex h-9 w-8 items-center justify-center text-xl leading-none"
      >
        +
      </button>
    </div>
  );
}

function DishRow({
  dish,
  currency,
  canOrder,
  qty,
  onAdd,
  onSet,
}: {
  dish: GuestDish;
  currency: string;
  canOrder: boolean;
  qty: (variantId: string) => number;
  onAdd: (variant: Variant) => void;
  onSet: (variantId: string, quantity: number) => void;
}) {
  const note = allergenNote(dish.allergens);
  return (
    <li className="flex gap-2.5 border-b border-line py-4 last:border-b-0">
      <VegMark kind={dietOf(dish.tags)} className="mt-1 shrink-0" />
      <div className="min-w-0 flex-1">
        <h3 className="font-display text-[17px] font-semibold leading-snug">
          {dish.name}
          {dish.is_bestseller && (
            <span className="ml-2 inline-block rounded bg-saffron-tint px-1.5 py-0.5 align-middle font-sans text-xs font-semibold text-saffron-ink">
              Bestseller
            </span>
          )}
        </h3>
        {dish.description && <p className="mt-1 text-[15px] leading-snug text-muted">{dish.description}</p>}
        <p className={`mt-1.5 text-[13px] ${note.unknown ? "font-medium text-saffron-ink" : "text-muted"}`}>{note.text}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {dish.variants.map((v) => (
            <SizeControl
              key={v.id}
              dish={dish.name}
              variant={v}
              currency={currency}
              quantity={qty(v.id)}
              canOrder={canOrder}
              onAdd={() => onAdd(v)}
              onSet={(q) => onSet(v.id, q)}
            />
          ))}
        </div>
      </div>
    </li>
  );
}

function Skeleton({ slow }: { slow: boolean }) {
  return (
    <main className="mx-auto max-w-xl px-5 pt-8" aria-busy="true">
      <div className="h-8 w-48 animate-pulse rounded-lg bg-line" />
      <div className="mt-8 space-y-6">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-2">
            <div className="h-5 w-2/3 animate-pulse rounded bg-line" />
            <div className="h-4 w-full animate-pulse rounded bg-line" />
            <div className="h-11 w-32 animate-pulse rounded-xl bg-line" />
          </div>
        ))}
      </div>
      <p className="mt-8 text-sm text-muted" role="status">
        {slow ? "Waking up the server. This can take up to a minute after a quiet spell…" : "Loading the menu…"}
      </p>
    </main>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <main className="mx-auto max-w-md px-5 pt-16">
      <h1 className="font-display text-2xl font-bold">{title}</h1>
      <p className="mt-2 text-muted">{body}</p>
    </main>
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
  const [active, setActive] = useState<string | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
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
    () => menu?.categories.some((c) => c.dishes.some((d) => dietOf(d.tags) === "veg")) ?? false,
    [menu],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (menu?.categories ?? [])
      .map((c) => ({
        ...c,
        dishes: c.dishes.filter(
          (d) =>
            (!vegOnly || dietOf(d.tags) === "veg") &&
            (!q || d.name.toLowerCase().includes(q) || (d.description ?? "").toLowerCase().includes(q)),
        ),
      }))
      .filter((c) => c.dishes.length > 0);
  }, [menu, search, vegOnly]);

  // Highlight the category tab for the section that is currently under the sticky bar.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-category]"));
      if (sections.length === 0) return;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let current = sections[0];
      for (const s of sections) if (s.getBoundingClientRect().top <= 150) current = s;
      if (atBottom) current = sections[sections.length - 1];
      setActive(current.dataset.category!);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [shown]);

  // Keep the active tab visible in the tab row.
  useEffect(() => {
    const row = tabsRef.current;
    const tab = row?.querySelector<HTMLElement>('[aria-current="true"]');
    if (row && tab) row.scrollTo({ left: tab.offsetLeft - row.clientWidth / 2 + tab.clientWidth / 2, behavior: "smooth" });
  }, [active]);

  if (!table || !code) {
    return <Notice title="Scan the QR code on your table" body="Point your phone camera at the code on your table to see the menu." />;
  }
  if (error) return <Notice title="This QR code is not working" body={error} />;
  if (!menu) return <Skeleton slow={slow} />;

  const goTo = (name: string) =>
    document.getElementById(`cat-${name}`)?.scrollIntoView({ block: "start" });

  return (
    <main className="mx-auto max-w-xl pb-28">
      <header className="flex items-start justify-between gap-4 px-5 pb-4 pt-6">
        <div className="min-w-0">
          <h1 className="font-display text-[28px] font-bold leading-tight">{menu.restaurant.name}</h1>
          {myOrders.length > 0 && (
            <Link href={`/order/${myOrders[myOrders.length - 1]}`} className="mt-1 inline-block text-sm font-medium text-brand underline underline-offset-2">
              {myOrders.length === 1 ? "Track your order" : `Your orders (${myOrders.length})`}
            </Link>
          )}
        </div>
        <Plate number={menu.table} />
      </header>

      {!menu.restaurant.is_open && (
        <p className="mx-5 mb-3 rounded-xl bg-saffron-tint p-3 text-sm text-saffron-ink">
          This restaurant is not taking orders right now. You can still look at the menu.
        </p>
      )}

      <div className="sticky top-0 z-10 border-b border-line bg-paper/95 backdrop-blur">
        <div className="flex gap-2 px-5 pb-2 pt-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search the menu"
            aria-label="Search the menu"
            className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3.5 text-base placeholder:text-muted/70"
          />
          {hasVeg && (
            <button
              onClick={() => setVegOnly((v) => !v)}
              aria-pressed={vegOnly}
              className={`flex h-11 shrink-0 items-center gap-2 rounded-xl border px-3 text-sm font-medium ${
                vegOnly ? "border-veg bg-veg text-white" : "border-line bg-surface"
              }`}
            >
              <span className="flex h-4 w-4 items-center justify-center rounded-sm border-[1.5px] border-veg bg-white">
                <span className="h-2 w-2 rounded-full bg-veg" />
              </span>
              Veg only
            </button>
          )}
        </div>
        <div ref={tabsRef} className="flex gap-6 overflow-x-auto px-5 [scrollbar-width:none]">
          {shown.map((c) => {
            const on = (active ?? shown[0]?.name) === c.name;
            return (
              <button
                key={c.name}
                onClick={() => goTo(c.name)}
                aria-current={on ? "true" : undefined}
                className={`shrink-0 border-b-[3px] pb-2 pt-1 text-[15px] ${
                  on ? "border-brand font-semibold text-ink" : "border-transparent text-muted"
                }`}
              >
                {c.name}
              </button>
            );
          })}
        </div>
      </div>

      <div className="px-5">
        {shown.length === 0 && (
          <p className="pt-8 text-muted">Nothing matches that. Try a different word, or turn off Veg only.</p>
        )}
        {shown.map((c) => (
          <section key={c.name} id={`cat-${c.name}`} data-category={c.name} className="scroll-mt-32 pt-6">
            <h2 className="font-display text-xl font-bold">{c.name}</h2>
            <ul>
              {c.dishes.map((d) => (
                <DishRow
                  key={d.id}
                  dish={d}
                  currency={menu.restaurant.currency}
                  canOrder={menu.restaurant.is_open}
                  qty={(id) => cart.lines.find((l) => l.variantId === id)?.quantity ?? 0}
                  onAdd={(v) => cart.add({ variantId: v.id, dishName: d.name, label: v.label, price: v.price })}
                  onSet={cart.setQuantity}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>

      {cart.count > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 px-4 pb-4">
          <button
            onClick={() => setCartOpen(true)}
            className="mx-auto flex h-14 w-full max-w-xl animate-rise items-center justify-between rounded-2xl bg-brand pl-4 pr-5 text-white shadow-[0_8px_24px_rgba(32,46,122,0.35)] active:bg-brand-deep"
          >
            <span className="flex items-center gap-3 text-lg font-semibold">
              <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-saffron px-1.5 font-display text-sm font-bold text-ink">
                {cart.count}
              </span>
              View order
            </span>
            <span className="font-display text-xl font-bold">{formatMoney(cart.total, menu.restaurant.currency)}</span>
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
    <Suspense fallback={<Skeleton slow={false} />}>
      <GuestMenuView />
    </Suspense>
  );
}
