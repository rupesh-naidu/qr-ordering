"use client";

import { useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

export default function CreateRestaurant({
  token,
  onCreated,
}: {
  token: string;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/restaurants", token, {
        method: "POST",
        body: JSON.stringify({ name, slug }),
      });
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    }
    setBusy(false);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded border p-4">
      <h2 className="text-lg font-semibold">Set up your restaurant</h2>
      <p className="text-sm text-gray-500">
        You will be its owner. You can add waiters and kitchen staff afterwards.
      </p>

      <label className="block text-sm">
        Restaurant name
        <input
          required
          minLength={2}
          maxLength={80}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(toSlug(e.target.value));
          }}
          className="mt-1 w-full rounded border px-3 py-2"
          placeholder="Spice Garden"
        />
      </label>

      <label className="block text-sm">
        Web address
        <input
          required
          minLength={3}
          maxLength={40}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          title="Lowercase letters, numbers and single dashes, at least 3 characters"
          value={slug}
          onChange={(e) => {
            setSlug(e.target.value.toLowerCase());
            setSlugEdited(true);
          }}
          className="mt-1 w-full rounded border px-3 py-2"
          placeholder="spice-garden"
        />
        <span className="mt-1 block text-xs text-gray-500">
          Customers will open …/r/{slug || "your-name"}
        </span>
      </label>

      {error && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}

      <button
        type="submit"
        disabled={busy}
        className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {busy ? "Creating…" : "Create restaurant"}
      </button>
    </form>
  );
}
