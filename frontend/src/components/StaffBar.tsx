import Link from "next/link";

/** The bar at the top of the waiter and kitchen screens. */
export default function StaffBar({ title, screen, live }: { title: string; screen: string; live: boolean }) {
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-paper/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
        <Link
          href="/dashboard"
          aria-label="Back to the dashboard"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-lg"
        >
          ←
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-xl font-bold leading-tight">{title}</h1>
          <p className="text-sm text-muted">{screen}</p>
        </div>
        <span
          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium ${
            live ? "border-veg/30 bg-white text-ink" : "border-line bg-white text-muted"
          }`}
        >
          <span className={`h-2 w-2 rounded-full ${live ? "animate-pulse bg-veg" : "bg-muted/50"}`} aria-hidden />
          {live ? "Live" : "Refreshing every 15 s"}
        </span>
      </div>
    </header>
  );
}

export function ScreenMessage({ title, body, backToDashboard }: { title: string; body?: string; backToDashboard?: boolean }) {
  return (
    <main className="mx-auto max-w-md px-5 pt-16">
      <h1 className="font-display text-2xl font-bold">{title}</h1>
      {body && <p className="mt-2 text-muted">{body}</p>}
      {backToDashboard && (
        <Link href="/dashboard" className="btn btn-secondary mt-5">
          Back to the dashboard
        </Link>
      )}
    </main>
  );
}
