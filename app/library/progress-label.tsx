"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import type { LibraryListItem } from "@/lib/dal";
import { cn } from "@/lib/utils";

const LABELS = { "Caught up": "Caught Up", "New episode": "New Episode", "New season": "New Season" } as const;
const FADE_MS = 200;

/** A show's P4 label (AC11i), on its library card and beside the show page's progress headline: Caught Up (the calm
 *  "All Watched" look, an orange check dot) or New Episode / New Season (the orange tint). On a state change it fades
 *  in or out (200ms); on load it's simply there. Its look is `.lib-card-label` in library.css, which both views load;
 *  `className` places it in each view. */
export function ProgressLabel({ label, className }: { label: LibraryListItem["progressLabel"]; className?: string }) {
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
      className={cn("lib-card-label", calm ? "lib-card-label-calm" : "lib-card-label-new", className)}
      data-enter={entering || undefined}
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
    >
      {calm && <span className="lib-card-label-dot"><Check aria-hidden="true" strokeWidth={3.2} /></span>}
      {shown}
    </span>
  );
}
