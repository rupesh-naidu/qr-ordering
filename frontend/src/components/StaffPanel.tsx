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
    <section className="mt-4 rounded border p-4">
      <h3 className="font-semibold">Your team</h3>
      <p className="text-sm text-gray-500">
        Staff must create their own account first (on the sign-in page). Then add them here by
        email.
      </p>

      <ul className="mt-3 divide-y text-sm">
        {staff === null && <li className="py-2 text-gray-500">Loading…</li>}
        {staff?.length === 0 && <li className="py-2 text-gray-500">No staff yet.</li>}
        {staff?.map((m) => (
          <li key={m.user_id} className="flex items-center justify-between py-2">
            <span>
              {m.email} <span className="ml-2 rounded bg-gray-100 px-2 py-0.5 text-xs">{m.role}</span>
            </span>
            <button onClick={() => remove(m)} className="text-red-600 underline">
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
          className="min-w-0 flex-1 rounded border px-3 py-2 text-sm"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as "waiter" | "kitchen")}
          className="rounded border px-2 py-2 text-sm"
        >
          <option value="waiter">Waiter</option>
          <option value="kitchen">Kitchen</option>
        </select>
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-50"
        >
          Add
        </button>
      </form>

      {error && <p className="mt-3 rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}
    </section>
  );
}
