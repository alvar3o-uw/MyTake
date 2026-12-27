"use client";

import { useCarriedItem } from "../carried";
import { ShowSkeleton } from "./show-skeleton";

/** The page's loading state: with the entry's details when it was opened from the library's panel. */
export function ShowLoading() {
  return <ShowSkeleton item={useCarriedItem()} />;
}
