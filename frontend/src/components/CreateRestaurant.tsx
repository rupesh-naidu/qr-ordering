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
    <form onSubmit={onSubmit} className="card space-y-4">
      <h2 className="font-display text-xl font-bold">Set up your restaurant</h2>
      <p className="text-sm text-muted">
        You will be its owner. You can add waiters and kitchen staff afterwards.
      </p>

      <label className="block text-sm font-medium">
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
          className="field mt-1.5"
          placeholder="Spice Garden"
        />
      </label>

      <label className="block text-sm font-medium">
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
          className="field mt-1.5"
          placeholder="spice-garden"
        />
        <span className="mt-1 block text-xs font-normal text-muted">
          Customers will open …/r/{slug || "your-name"}
        </span>
      </label>

      {error && <p className="alert alert-error">{error}</p>}

      <button
        type="submit"
        disabled={busy}
        className="btn btn-primary btn-lg"
      >
        {busy ? "Creating…" : "Create restaurant"}
      </button>
    </form>
  );
}
