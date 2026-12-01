"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Plate from "@/components/Plate";
import { apiFetch, ApiError, type TableInfo } from "@/lib/api";

export default function TablesPanel({
  restaurantId,
  token,
}: {
  restaurantId: string;
  token: string;
}) {
  const base = `/restaurants/${restaurantId}/tables`;
  const [tables, setTables] = useState<TableInfo[] | null>(null);
  const [count, setCount] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<TableInfo[]>(base, token)
      .then((data) => {
        if (!cancelled) setTables(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Could not load tables.");
      });
    return () => {
      cancelled = true;
    };
  }, [base, token]);

  async function run(path: string, init: RequestInit) {
    setBusy(true);
    setError(null);
    try {
      setTables(await apiFetch<TableInfo[]>(path, token, init));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
    setBusy(false);
  }

  async function copy(t: TableInfo) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${t.path}`);
      setCopied(t.table_number);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setError("Could not copy. Use Open and copy the address from the browser.");
    }
  }

  return (
    <section className="card">
      <h3 className="font-display text-lg font-bold">Tables</h3>
      <p className="mt-1 text-sm text-muted">
        Each table gets its own secret link and QR code. Print them, cut them out and put one on each table.
      </p>
      {tables && tables.length > 0 && (
        <Link href={`/print/${restaurantId}`} className="btn btn-primary mt-3">
          Print QR codes
        </Link>
      )}

      <form
        className="mt-4 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(base, { method: "PUT", body: JSON.stringify({ count }) });
        }}
      >
        <label className="text-sm font-medium" htmlFor="table-count">
          Number of tables
        </label>
        <input
          id="table-count"
          type="number"
          min={1}
          max={100}
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
          className="field w-20"
        />
        <button disabled={busy} className="btn btn-secondary h-11">
          {tables && tables.length > 0 ? "Add tables" : "Set up tables"}
        </button>
      </form>

      {error && <p className="alert alert-error mt-3">{error}</p>}

      {tables && tables.length > 0 && (
        <ul className="mt-4 divide-y divide-line text-sm">
          {tables.map((t) => (
            <li key={t.table_number} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <Plate number={t.table_number} size="sm" />
              <span className="flex gap-4">
                <a href={t.path} target="_blank" rel="noreferrer" className="font-medium text-brand underline underline-offset-2">
                  Open
                </a>
                <button onClick={() => copy(t)} className="font-medium text-brand underline underline-offset-2">
                  {copied === t.table_number ? "Copied" : "Copy link"}
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`Make a new link for table ${t.table_number}? The old QR code will stop working.`))
                      run(`${base}/${t.table_number}/regenerate`, { method: "POST" });
                  }}
                  className="font-medium text-nonveg underline underline-offset-2"
                >
                  New link
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
