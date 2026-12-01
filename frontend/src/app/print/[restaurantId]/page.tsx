"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import QRCode from "qrcode";
import type { Session } from "@supabase/supabase-js";
import { getSupabase } from "@/lib/supabase";
import { apiFetch, ApiError, type Me, type TableInfo } from "@/lib/api";

type Card = { table: number; qr: string };

function isLocal(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host.endsWith(".local");
}

function SheetView() {
  const { restaurantId } = useParams<{ restaurantId: string }>();
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [name, setName] = useState("");
  const [cards, setCards] = useState<Card[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const token = session?.access_token;
  const configured = getSupabase() !== null;

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) setSession(data.session);
      else router.replace("/login");
    });
  }, [router]);

  // Only the owner may print: the table links are secret.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiFetch<Me>("/me", token)
      .then(async (me) => {
        const m = me.memberships.find((x) => x.restaurant_id === restaurantId);
        if (!m || m.role !== "owner") {
          if (!cancelled) setDenied(true);
          return;
        }
        const tables = await apiFetch<TableInfo[]>(`/restaurants/${restaurantId}/tables`, token);
        const made = await Promise.all(
          tables.map(async (t) => ({
            table: t.table_number,
            qr: await QRCode.toDataURL(`${window.location.origin}${t.path}`, {
              errorCorrectionLevel: "M",
              margin: 1,
              width: 600,
            }),
          })),
        );
        if (!cancelled) {
          setName(m.name);
          setCards(made);
        }
      })
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Something went wrong."));
    return () => {
      cancelled = true;
    };
  }, [token, restaurantId]);

  if (!configured) return <main className="p-6 text-muted">Not set up yet.</main>;
  if (denied)
    return (
      <main className="mx-auto max-w-md px-5 pt-16">
        <h1 className="font-display text-2xl font-bold">Only the owner can print table codes.</h1>
        <Link href="/dashboard" className="btn btn-secondary mt-5">
          Back to the dashboard
        </Link>
      </main>
    );
  if (error) return <main className="mx-auto max-w-md p-6"><p className="alert alert-error">{error}</p></main>;
  if (!cards) return <main className="p-6 text-muted">Making your QR codes…</main>;

  const local = isLocal(window.location.hostname);

  return (
    <main className="mx-auto max-w-4xl p-4 print:max-w-none print:p-0">
      <div className="mb-4 space-y-3 print:hidden">
        <Link href="/dashboard" className="text-sm font-medium text-brand underline underline-offset-2">
          ← Back to the dashboard
        </Link>
        <h1 className="font-display text-2xl font-bold">Table QR codes</h1>
        {local && (
          <p className="alert alert-warn">
            You opened this from <b>{window.location.host}</b>, so these QR codes only work on this computer. To print the
            real ones, open this page from your live website address.
          </p>
        )}
        {cards.length === 0 ? (
          <p className="alert alert-warn">
            You have no tables yet. Set up your tables on the dashboard first.
          </p>
        ) : (
          <>
            <p className="text-sm text-muted">
              {cards.length} {cards.length === 1 ? "card" : "cards"}, six to a page. Click Print, then choose{" "}
              <b>Save as PDF</b> or your printer. Set margins to Default and turn off headers and footers.
              If you make a new link for a table, print its card again, because the old code stops working.
            </p>
            <button onClick={() => window.print()} className="btn btn-primary btn-lg">
              Print / Save as PDF
            </button>
          </>
        )}
      </div>

      <ul className="sheet grid grid-cols-2 gap-3 print:gap-0">
        {cards.map((c) => (
          <li
            key={c.table}
            className="flex h-[88mm] break-inside-avoid flex-col items-center justify-between rounded border border-dashed border-muted/60 p-4 text-center print:rounded-none"
          >
            <p className="font-display text-xl font-bold leading-tight">{name}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={c.qr} alt={`QR code for table ${c.table}`} className="h-[48mm] w-[48mm]" />
            <div>
              <p className="font-display text-3xl font-extrabold">Table {c.table}</p>
              <p className="text-xs text-muted">Scan to see the menu and order</p>
            </div>
          </li>
        ))}
      </ul>

      <style>{`@page { size: A4; margin: 10mm; }`}</style>
    </main>
  );
}

export default function PrintPage() {
  return (
    <Suspense fallback={<main className="p-6 text-gray-500">Loading…</main>}>
      <SheetView />
    </Suspense>
  );
}
