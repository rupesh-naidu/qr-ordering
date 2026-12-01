"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, publicFetch } from "@/lib/api";
import { getStored, setStored } from "@/lib/stored";

type Turn = { role: "user" | "assistant"; content: string; failed?: boolean };

const SUGGESTIONS = ["What's popular here?", "Any vegetarian dishes?", "What has no dairy?"];

/** One random id per browser tab. It only lets the server rate-limit, it identifies nobody. */
function sessionId(): string {
  const existing = getStored<string | null>("chat-session", null);
  if (existing) return existing;
  const fresh = crypto.randomUUID();
  setStored("chat-session", fresh);
  return fresh;
}

export default function MenuBot({ slug, table, code }: { slug: string; table: string; code: string }) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [turns, busy, open]);

  async function send(raw: string) {
    const message = raw.trim();
    if (!message || busy) return;
    const history = turns.filter((t) => !t.failed).slice(-10).map(({ role, content }) => ({ role, content }));
    setTurns((t) => [...t, { role: "user", content: message }]);
    setText("");
    setBusy(true);
    try {
      const res = await publicFetch<{ reply: string }>(`/public/restaurants/${encodeURIComponent(slug)}/chat`, {
        method: "POST",
        body: JSON.stringify({ table: Number(table), token: code, session_id: sessionId(), message, history }),
      });
      setTurns((t) => [...t, { role: "assistant", content: res.reply }]);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Something went wrong.";
      setTurns((t) => [...t, { role: "assistant", content: msg, failed: true }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-20 right-4 z-20 rounded-full bg-white px-4 py-2 text-sm font-medium shadow-lg ring-1 ring-black/10"
      >
        Ask about the menu
      </button>

      {open && (
        <div className="fixed inset-0 z-30 flex items-end bg-black/40" onClick={() => setOpen(false)}>
          <section
            role="dialog"
            aria-label="Menu assistant"
            onClick={(e) => e.stopPropagation()}
            className="mx-auto flex max-h-[85vh] w-full max-w-xl flex-col rounded-t-2xl bg-white"
          >
            <header className="flex items-center justify-between border-b px-4 py-3">
              <div>
                <h2 className="font-semibold">Menu assistant</h2>
                <p className="text-xs text-gray-500">AI can make mistakes. For allergies, always check with staff.</p>
              </div>
              <button onClick={() => setOpen(false)} aria-label="Close" className="px-2 text-xl">
                ×
              </button>
            </header>

            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              {turns.length === 0 && (
                <div className="space-y-2">
                  <p className="text-sm text-gray-600">Ask me about dishes, prices, ingredients or what to try.</p>
                  <div className="flex flex-wrap gap-2">
                    {SUGGESTIONS.map((s) => (
                      <button key={s} onClick={() => send(s)} className="rounded-full border px-3 py-1 text-sm">
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {turns.map((t, i) => (
                <p
                  key={i}
                  className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${
                    t.role === "user"
                      ? "ml-auto bg-black text-white"
                      : t.failed
                        ? "bg-amber-50 text-amber-900"
                        : "bg-gray-100"
                  }`}
                >
                  {t.content}
                </p>
              ))}
              {busy && <p className="w-fit rounded-2xl bg-gray-100 px-3 py-2 text-sm text-gray-500">Thinking…</p>}
              <div ref={endRef} />
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                send(text);
              }}
              className="flex gap-2 border-t p-3"
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={500}
                placeholder="Ask a question"
                aria-label="Your question"
                className="flex-1 rounded-full border px-4 py-2 text-sm"
              />
              <button disabled={busy || !text.trim()} className="rounded-full bg-black px-4 py-2 text-sm text-white disabled:opacity-30">
                Send
              </button>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
