"use client";

import { useSyncExternalStore } from "react";

/**
 * Tiny store on top of sessionStorage (it lives until the guest closes the tab).
 * Components re-render when a value changes, in this tab, without any effect code.
 * If the browser blocks storage (private mode) it quietly falls back to memory.
 */
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; value: unknown }>();

function readRaw(key: string): string | null {
  try {
    return sessionStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

export function setStored<T>(key: string, value: T | null) {
  const raw = value === null ? null : JSON.stringify(value);
  if (raw === null) memory.delete(key);
  else memory.set(key, raw);
  try {
    if (raw === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, raw);
  } catch {
    /* memory copy is enough */
  }
  listeners.forEach((l) => l());
}

export function getStored<T>(key: string, empty: T): T {
  const raw = readRaw(key);
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.value as T;
  let value: T = empty;
  if (raw !== null) {
    try {
      value = JSON.parse(raw) as T;
    } catch {
      value = empty;
    }
  }
  cache.set(key, { raw, value });
  return value;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** `empty` must be a constant defined outside the component so it stays the same object. */
export function useStored<T>(key: string, empty: T): T {
  return useSyncExternalStore(
    subscribe,
    () => getStored(key, empty),
    () => empty,
  );
}
