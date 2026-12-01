"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Plate from "@/components/Plate";
import VegMark from "@/components/VegMark";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

type Health = "checking" | "up" | "down";

function Status({ label, state }: { label: string; state: Health }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      <span
        className={`h-2.5 w-2.5 rounded-full ${state === "up" ? "bg-veg" : state === "down" ? "bg-nonveg" : "animate-pulse bg-muted/50"}`}
        aria-hidden
      />
      <span className="font-medium">{label}</span>
      <span className="text-muted">{state === "checking" ? "checking…" : state === "up" ? "running" : "not reachable"}</span>
    </li>
  );
}

const STEPS = [
  { who: "Guest", text: "Scans the code on the table, browses the menu on their phone and places an order. No app, no account." },
  { who: "Waiter", text: "Sees the order the moment it arrives, fixes it if needed, and accepts it." },
  { who: "Kitchen", text: "Cooks in first-come order, marks it ready, and the waiter serves it." },
];

export default function Home() {
  const [api, setApi] = useState<Health>("checking");
  const [db, setDb] = useState<Health>("checking");

  useEffect(() => {
    fetch(`${API_URL}/health`)
      .then((r) => setApi(r.ok ? "up" : "down"))
      .catch(() => setApi("down"));
    fetch(`${API_URL}/health/db`)
      .then((r) => r.json())
      .then((b) => setDb(b?.status === "ok" ? "up" : "down"))
      .catch(() => setDb("down"));
  }, []);

  return (
    <main className="mx-auto max-w-3xl px-5 pb-16 pt-14">
      <div className="flex items-center gap-3">
        <Plate number={7} />
        <VegMark kind="veg" />
        <VegMark kind="nonveg" />
      </div>
      <h1 className="mt-6 max-w-xl font-display text-4xl font-bold leading-[1.1] sm:text-5xl">
        Scan the table. Order. Watch it arrive.
      </h1>
      <p className="mt-4 max-w-xl text-lg text-muted">
        Dine-in ordering for restaurants: guests order from a QR code on the table, and the waiter and kitchen see every order live.
      </p>
      <div className="mt-7 flex flex-wrap gap-3">
        <Link href="/login" className="btn btn-primary btn-lg">
          Sign in as staff or owner
        </Link>
      </div>
      <p className="mt-3 text-sm text-muted">Guests do not sign in. They scan the QR code on their table.</p>

      <ol className="mt-14 grid gap-4 sm:grid-cols-3">
        {STEPS.map((s) => (
          <li key={s.who} className="card">
            <h2 className="font-display text-lg font-bold">{s.who}</h2>
            <p className="mt-1 text-[15px] leading-snug text-muted">{s.text}</p>
          </li>
        ))}
      </ol>

      <ul className="mt-14 space-y-2 border-t border-line pt-6">
        <Status label="Server" state={api} />
        <Status label="Database" state={db} />
      </ul>
      <p className="mt-2 text-xs text-muted">The free server sleeps when idle, so the first check can take up to a minute.</p>
    </main>
  );
}
