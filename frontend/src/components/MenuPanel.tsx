"use client";

import { useEffect, useRef, useState } from "react";
import {
  API_URL,
  apiFetch,
  ApiError,
  type MenuIssue,
  type MenuPreview,
  formatMoney,
  type SavedMenu,
} from "@/lib/api";

function IssueList({ issues, tone }: { issues: MenuIssue[]; tone: "red" | "amber" }) {
  const box = tone === "red" ? "alert-error" : "alert-warn";
  return (
    <ul className={`alert mt-3 space-y-1 ${box}`}>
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
  new: "bg-brand-tint text-brand-deep",
  changed: "bg-saffron-tint text-saffron-ink",
  same: "bg-line text-muted",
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
    <section className="card">
      <h3 className="font-display text-lg font-bold">Menu</h3>
      <p className="mt-1 text-sm text-muted">
        Fill in the Excel template, then upload it. You will see a preview before anything is saved.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <a href={`${API_URL}/menu-template.xlsx`} className="btn btn-secondary">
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
          className="min-w-0 text-sm file:mr-3 file:h-10 file:cursor-pointer file:rounded-xl file:border file:border-line file:bg-surface file:px-4 file:text-sm file:font-semibold"
        />
        <button
          onClick={check}
          disabled={!file || busy !== null}
          className="btn btn-primary"
        >
          {busy === "check" ? "Checking…" : "Check file"}
        </button>
      </div>

      {error && <p className="alert alert-error mt-3">{error}</p>}
      {notice && <p className="alert alert-ok mt-3">{notice}</p>}

      {preview && preview.errors.length > 0 && (
        <>
          <p className="mt-3 text-sm font-medium text-nonveg">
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
                , <strong className="text-saffron-ink">{preview.plan.summary.hidden} will be hidden</strong>
              </>
            )}
            .
          </p>
          <ul className="mt-2 max-h-64 space-y-1 overflow-auto text-sm">
            {preview.plan.dishes
              .filter((d) => d.status !== "same")
              .map((d) => (
                <li key={d.name}>
                  <span className={`chip mr-2 ${BADGE[d.status]}`}>{d.status}</span>
                  {d.name}
                  {d.changes.length > 0 && <span className="text-muted"> ({d.changes.join("; ")})</span>}
                </li>
              ))}
            {preview.plan.hidden.map((name) => (
              <li key={`h-${name}`}>
                <span className="chip mr-2 bg-saffron-tint text-saffron-ink">hide</span>
                {name} <span className="text-muted">(not in the file, guests will not see it)</span>
              </li>
            ))}
          </ul>
          <button
            onClick={apply}
            disabled={busy !== null}
            className="btn btn-primary mt-3"
          >
            {busy === "apply" ? "Saving…" : "Save this menu"}
          </button>
        </div>
      )}

      <div className="mt-6 border-t border-line pt-4">
        <h4 className="font-display font-bold">Current menu</h4>
        {!saved && !error && <p className="mt-1 text-sm text-muted">Loading…</p>}
        {saved && saved.dishes.length === 0 && (
          <p className="mt-1 text-sm text-muted">No dishes yet. Download the template, fill it in, and upload it above.</p>
        )}
        {[...byCategory.entries()].map(([cat, dishes]) => (
          <div key={cat} className="mt-3">
            <p className="text-sm font-semibold text-brand-deep">{cat}</p>
            <ul className="mt-1 space-y-1 text-sm">
              {dishes.map((d) => (
                <li key={d.id} className={d.is_available ? "" : "text-muted line-through"}>
                  {d.name}
                  {d.is_bestseller && " ★"}
                  <span className="text-muted">
                    {" "}
                    {d.variants
                      .filter((v) => v.is_available || !d.is_available)
                      .map((v) => `${v.label ? v.label + " " : ""}${formatMoney(v.price, saved?.currency ?? "INR")}`)
                      .join(" · ")}
                  </span>
                  {d.allergens === null && <span className="ml-2 text-xs font-medium text-saffron-ink">allergens unknown</span>}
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
