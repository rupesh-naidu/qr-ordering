"use client";

import { useEffect, useState } from "react";
import { apiFetch, ApiError, type StaffMember } from "@/lib/api";

export default function StaffPanel({
  restaurantId,
  token,
}: {
  restaurantId: string;
  token: string;
}) {
  const base = `/restaurants/${restaurantId}/staff`;
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"waiter" | "kitchen">("waiter");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);

  useEffect(() => {
    let cancelled = false;
    apiFetch<StaffMember[]>(base, token)
      .then((data) => {
        if (!cancelled) setStaff(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Could not load your team.");
      });
    return () => {
      cancelled = true;
    };
  }, [base, token, reloadKey]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(base, token, { method: "POST", body: JSON.stringify({ email, role }) });
      setEmail("");
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
    setBusy(false);
  }

  async function remove(member: StaffMember) {
    if (!window.confirm(`Remove ${member.email} from your team?`)) return;
    setError(null);
    try {
      await apiFetch(`${base}/${member.user_id}`, token, { method: "DELETE" });
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
  }

  return (
    <section className="card">
      <h3 className="font-display text-lg font-bold">Your team</h3>
      <p className="mt-1 text-sm text-muted">
        Staff must create their own account first (on the sign-in page). Then add them here by
        email.
      </p>

      <ul className="mt-3 divide-y divide-line text-sm">
        {staff === null && <li className="py-2 text-muted">Loading…</li>}
        {staff?.length === 0 && <li className="py-2 text-muted">No staff yet. Add your first waiter or kitchen account below.</li>}
        {staff?.map((m) => (
          <li key={m.user_id} className="flex items-center justify-between gap-3 py-3">
            <span className="min-w-0 break-all">
              {m.email} <span className="chip ml-2 bg-brand-tint text-brand-deep">{m.role}</span>
            </span>
            <button onClick={() => remove(m)} className="shrink-0 text-sm font-medium text-nonveg underline underline-offset-2">
              Remove
            </button>
          </li>
        ))}
      </ul>

      <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="staff@example.com"
          className="field min-w-0 flex-1"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as "waiter" | "kitchen")}
          className="field w-auto"
        >
          <option value="waiter">Waiter</option>
          <option value="kitchen">Kitchen</option>
        </select>
        <button
          type="submit"
          disabled={busy}
          className="btn btn-primary h-11"
        >
          Add
        </button>
      </form>

      {error && <p className="alert alert-error mt-3">{error}</p>}
    </section>
  );
}
