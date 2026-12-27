import type { LibraryItem } from "@/app/library/types";

/** The library entry whose show page is opening, so the page's loading state shows what the panel already knew. It
 *  lasts until the page is left (or never came in). */
type Carried = { path: string; item: LibraryItem; arrived: boolean };
let carried: Carried | null = null;
const ARRIVAL_LIMIT_MS = 10_000;

export function carryShow(path: string, item: LibraryItem) {
  const next = { path, item, arrived: false };
  carried = next;
  setTimeout(() => { if (carried === next && !next.arrived) carried = null; }, ARRIVAL_LIMIT_MS);
}

/** The route changed: the carried show is in, or it was and has been left. */
export function carriedRoute(pathname: string) {
  if (!carried) return;
  if (carried.path === pathname) carried.arrived = true;
  else if (carried.arrived) carried = null;
}

export const carriedShow = () => carried;
