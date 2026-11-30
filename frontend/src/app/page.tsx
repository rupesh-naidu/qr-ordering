"use client";

import { useEffect, useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

type DbHealth = {
  status: string;
  database?: string;
  restaurants?: number;
  missing_tables?: string[];
};

export default function Home() {
  const [api, setApi] = useState<"checking" | "ok" | "down">("checking");
  const [db, setDb] = useState<DbHealth | "down" | null>(null);

  useEffect(() => {
    fetch(`${API_URL}/health`)
      .then((r) => (r.ok ? setApi("ok") : setApi("down")))
      .catch(() => setApi("down"));

    fetch(`${API_URL}/health/db`)
      .then((r) => r.json())
      .then((body) => setDb(body))
      .catch(() => setDb("down"));
  }, []);

  const dbOk = db && db !== "down" && db.status === "ok";

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-bold">QR Ordering: Day 1 check</h1>
      <p className="mt-1 text-sm text-gray-500">API: {API_URL}</p>

      <ul className="mt-6 space-y-3">
        <li className="rounded border p-3">
          Backend:{" "}
          <strong>
            {api === "checking" ? "checking…" : api === "ok" ? "✅ running" : "❌ not reachable"}
          </strong>
        </li>
        <li className="rounded border p-3">
          Database:{" "}
          <strong>
            {db === null
              ? "checking…"
              : dbOk
                ? `✅ connected, ${db.restaurants} restaurants`
                : "❌ problem"}
          </strong>
          {db && db !== "down" && !dbOk && (
            <pre className="mt-2 overflow-auto text-xs">{JSON.stringify(db, null, 2)}</pre>
          )}
        </li>
      </ul>
    </main>
  );
}
