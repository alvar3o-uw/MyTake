"use client";

import { useSyncExternalStore } from "react";
import type { LibraryItem } from "@/app/library/types";

/** The library entry whose show page is opening, so the page's loading state shows what the panel already knew. It
 *  lasts until the page is left (or never came in), so another show's loading state can't wear it. */
type Carried = { path: string; item: LibraryItem; arrived: boolean };
let carried: Carried | null = null;
const listeners = new Set<() => void>();
const ARRIVAL_LIMIT_MS = 10_000;

function set(next: Carried | null) {
  carried = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function carryShow(path: string, item: LibraryItem) {
  const next = { path, item, arrived: false };
  set(next);
  setTimeout(() => { if (carried === next && !next.arrived) set(null); }, ARRIVAL_LIMIT_MS);
}

/** The route changed: the carried show is in, or it was and has been left. */
export function carriedRoute(pathname: string) {
  if (!carried) return;
  if (carried.path === pathname) carried.arrived = true;
  else if (carried.arrived) set(null);
}

export const carriedItem = () => carried?.item ?? null;
export const useCarriedItem = () => useSyncExternalStore(subscribe, carriedItem, () => null);
