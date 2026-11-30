"use client";

import { useEffect, useRef, useState } from "react";
import {
  API_URL,
  apiFetch,
  ApiError,
  type MenuIssue,
  type MenuPreview,
  type SavedMenu,
} from "@/lib/api";

function money(paise: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    }).format(paise / 100);
  } catch {
    return `${(paise / 100).toFixed(2)} ${currency}`;
  }
}

function IssueList({ issues, tone }: { issues: MenuIssue[]; tone: "red" | "amber" }) {
  const box = tone === "red" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-800";
  return (
    <ul className={`mt-3 space-y-1 rounded p-3 text-sm ${box}`}>
      {issues.map((i, n) => (
        <li key={n}>
          {i.row ? <strong>Row {i.row}{i.column ? `, ${i.column}` : ""}: </strong> : null}
          {i.message}
        </li>
      ))}
    </ul>
  );
}

const BADGE: Record<string, string> = {
  new: "bg-green-100 text-green-800",
  changed: "bg-blue-100 text-blue-800",
  same: "bg-gray-100 text-gray-600",
};

export default function MenuPanel({
  restaurantId,
  token,
}: {
  restaurantId: string;
  token: string;
}) {
  const base = `/restaurants/${restaurantId}/menu`;
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MenuPreview | null>(null);
  const [saved, setSaved] = useState<SavedMenu | null>(null);
  const [busy, setBusy] = useState<"check" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    apiFetch<SavedMenu>(base, token)
      .then((data) => {
        if (!cancelled) setSaved(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Could not load the menu.");
      });
    return () => {
      cancelled = true;
    };
  }, [base, token, reloadKey]);

  function upload(): FormData {
    const form = new FormData();
    form.append("file", file as File);
    return form;
  }

  async function check() {
    if (!file) return;
    setBusy("check");
    setError(null);
    setNotice(null);
    try {
      setPreview(await apiFetch<MenuPreview>(`${base}/preview`, token, { method: "POST", body: upload() }));
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
    setBusy(null);
  }

  async function apply() {
    if (!file) return;
    setBusy("apply");
    setError(null);
    try {
      await apiFetch(`${base}/import`, token, { method: "POST", body: upload() });
      setNotice("Menu saved.");
      setPreview(null);
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setReloadKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
    setBusy(null);
  }

  const byCategory = new Map<string, SavedMenu["dishes"]>();
  for (const d of saved?.dishes ?? []) byCategory.set(d.category, [...(byCategory.get(d.category) ?? []), d]);

  return (
    <section className="mt-4 rounded border p-4">
      <h3 className="font-semibold">Menu</h3>
      <p className="mt-1 text-sm text-gray-500">
        Fill in the Excel template, then upload it. You will see a preview before anything is saved.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <a href={`${API_URL}/menu-template.xlsx`} className="rounded border px-3 py-1 text-sm underline">
          Download template
        </a>
        <input
          ref={fileInput}
          type="file"
          accept=".xlsx"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setPreview(null);
            setNotice(null);
            setError(null);
          }}
          className="text-sm"
        />
        <button
          onClick={check}
          disabled={!file || busy !== null}
          className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-40"
        >
          {busy === "check" ? "Checking…" : "Check file"}
        </button>
      </div>

      {error && <p className="mt-3 rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p className="mt-3 rounded bg-green-50 p-3 text-sm text-green-800">{notice}</p>}

      {preview && preview.errors.length > 0 && (
        <>
          <p className="mt-3 text-sm font-medium text-red-700">
            Nothing was saved. Fix these in Excel, then choose the file again.
          </p>
          <IssueList issues={preview.errors} tone="red" />
        </>
      )}
      {preview && preview.warnings.length > 0 && <IssueList issues={preview.warnings} tone="amber" />}

      {preview?.plan && (
        <div className="mt-3">
          <p className="text-sm">
            <strong>{preview.plan.summary.new}</strong> new, <strong>{preview.plan.summary.changed}</strong> changed,{" "}
            <strong>{preview.plan.summary.same}</strong> unchanged
            {preview.plan.summary.hidden > 0 && (
              <>
                , <strong className="text-amber-700">{preview.plan.summary.hidden} will be hidden</strong>
              </>
            )}
            .
          </p>
          <ul className="mt-2 max-h-64 space-y-1 overflow-auto text-sm">
            {preview.plan.dishes
              .filter((d) => d.status !== "same")
              .map((d) => (
                <li key={d.name}>
                  <span className={`mr-2 rounded px-1.5 py-0.5 text-xs ${BADGE[d.status]}`}>{d.status}</span>
                  {d.name}
                  {d.changes.length > 0 && <span className="text-gray-500"> ({d.changes.join("; ")})</span>}
                </li>
              ))}
            {preview.plan.hidden.map((name) => (
              <li key={`h-${name}`}>
                <span className="mr-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">hide</span>
                {name} <span className="text-gray-500">(not in the file, guests will not see it)</span>
              </li>
            ))}
          </ul>
          <button
            onClick={apply}
            disabled={busy !== null}
            className="mt-3 rounded bg-green-700 px-3 py-1 text-sm text-white disabled:opacity-40"
          >
            {busy === "apply" ? "Saving…" : "Save this menu"}
          </button>
        </div>
      )}

      <div className="mt-5 border-t pt-3">
        <h4 className="text-sm font-semibold">Current menu</h4>
        {!saved && !error && <p className="mt-1 text-sm text-gray-500">Loading…</p>}
        {saved && saved.dishes.length === 0 && (
          <p className="mt-1 text-sm text-gray-500">No dishes yet. Upload your first menu above.</p>
        )}
        {[...byCategory.entries()].map(([cat, dishes]) => (
          <div key={cat} className="mt-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{cat}</p>
            <ul className="mt-1 space-y-1 text-sm">
              {dishes.map((d) => (
                <li key={d.id} className={d.is_available ? "" : "text-gray-400 line-through"}>
                  {d.name}
                  {d.is_bestseller && " ★"}
                  <span className="text-gray-500">
                    {" "}
                    {d.variants
                      .filter((v) => v.is_available || !d.is_available)
                      .map((v) => `${v.label ? v.label + " " : ""}${money(v.price, saved?.currency ?? "INR")}`)
                      .join(" · ")}
                  </span>
                  {d.allergens === null && <span className="ml-2 text-xs text-amber-700">allergens unknown</span>}
                  {!d.is_available && <span className="ml-2 text-xs">hidden</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
