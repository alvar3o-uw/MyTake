"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { LibraryItem } from "./types";

const LABELS = { "Caught up": "Caught Up", "New episode": "New Episode", "New season": "New Season" } as const;
const FADE_MS = 200;

/** A show card's P4 label from `listLibrary`: Caught Up (the calm "All Watched" look, an orange check dot) or New
 *  Episode / New Season (the orange tint), under the meta and "Watched Up to" (AC11i). On a state change it fades in
 *  or out (200ms); on load it's simply there. */
export function CardLabel({ label }: { label: LibraryItem["progressLabel"] }) {
  const text = label ? LABELS[label] : null;
  const [shown, setShown] = useState(text);
  const [entering, setEntering] = useState(false);
  if (text && text !== shown) {
    setShown(text);
    setEntering(true);
  }
  useEffect(() => {
    if (text || !shown) return;
    const timer = setTimeout(() => setShown(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [text, shown]);
  if (!shown) return null;
  const leaving = !text;
  const calm = shown === "Caught Up";
  return (
    <span
      className={cn("lib-card-label", calm ? "lib-card-label-calm" : "lib-card-label-new")}
      data-enter={entering || undefined}
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
    >
      {calm && <span className="lib-card-label-dot"><Check aria-hidden="true" strokeWidth={3.2} /></span>}
      {shown}
    </span>
  );
}
