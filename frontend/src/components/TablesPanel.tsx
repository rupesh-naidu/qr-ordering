"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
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
    <section className="mt-4 rounded border p-4">
      <h3 className="font-semibold">Tables</h3>
      <p className="mt-1 text-sm text-gray-500">
        Each table gets its own secret link and QR code. Print them, cut them out and put one on each table.
      </p>
      {tables && tables.length > 0 && (
        <Link href={`/print/${restaurantId}`} className="mt-2 inline-block rounded bg-black px-3 py-1.5 text-sm text-white">
          Print QR codes
        </Link>
      )}

      <form
        className="mt-3 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(base, { method: "PUT", body: JSON.stringify({ count }) });
        }}
      >
        <label className="text-sm" htmlFor="table-count">
          Number of tables
        </label>
        <input
          id="table-count"
          type="number"
          min={1}
          max={100}
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
          className="w-20 rounded border px-2 py-1 text-sm"
        />
        <button disabled={busy} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-40">
          {tables && tables.length > 0 ? "Add tables" : "Set up tables"}
        </button>
      </form>

      {error && <p className="mt-3 rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {tables && tables.length > 0 && (
        <ul className="mt-3 divide-y text-sm">
          {tables.map((t) => (
            <li key={t.table_number} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="font-medium">Table {t.table_number}</span>
              <span className="flex gap-3">
                <a href={t.path} target="_blank" rel="noreferrer" className="underline">
                  Open
                </a>
                <button onClick={() => copy(t)} className="underline">
                  {copied === t.table_number ? "Copied" : "Copy link"}
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`Make a new link for table ${t.table_number}? The old QR code will stop working.`))
                      run(`${base}/${t.table_number}/regenerate`, { method: "POST" });
                  }}
                  className="text-red-700 underline"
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
