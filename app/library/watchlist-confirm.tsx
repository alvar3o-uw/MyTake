"use client";

import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import type { updateEntryAction } from "@/app/actions/entries";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Entry } from "@/lib/dal";
import { cn } from "@/lib/utils";
import { useDelayedFlag } from "./hooks";

type UpdateResult = Awaited<ReturnType<typeof updateEntryAction>>;
/** What a "confirm-needed" reply said: the counts the move deletes and the progress revision they belong to. */
export type ConfirmAsk = { tickCount: number; seasonRatingCount: number; progressRevision: number };

const CONFIRM_ARM_MS = 400; // the confirm ignores clicks this long (craft.md's double-click Ban), as "Yes, delete"

const failures: Record<string, string> = {
  "title-unavailable": "TMDB isn't answering, so this show can't be checked. Try again in a minute.",
  "title-not-found": "TMDB no longer has this title.",
  "entry-not-found": "This entry was deleted. Close the panel to refresh.",
};
const CANT_SAVE = "Couldn't save. Check your connection and try again.";
const FOCUS_RING = "focus:outline-2 focus:outline-solid focus:outline-offset-3 focus:outline-primary";

function plural(count: number, one: string, many: string, none: string) {
  if (count === 0) return none;
  return `${count} ${count === 1 ? one : many}`;
}

function countsLine({ tickCount, seasonRatingCount }: Pick<ConfirmAsk, "tickCount" | "seasonRatingCount">) {
  const ticks = plural(tickCount, "ticked episode", "ticked episodes", "no ticked episodes");
  const ratings = plural(seasonRatingCount, "season rating", "season ratings", "no season ratings");
  return `This deletes ${ticks} and ${ratings}.`;
}

/** The Watchlist confirm (AC7): moving a show with ticks or season ratings to Watchlist deletes them, so the counts
 *  come first. OK sends the move again with the revision the counts belong to (`send`); if the progress moved since
 *  (a second tab), the reply asks again with the new counts. Cancel changes nothing. */
export function WatchlistConfirm({ ask, send, onSaved, onClose }: {
  ask: ConfirmAsk | null;
  send: (progressRevision: number) => Promise<UpdateResult>;
  onSaved: (entry: Entry) => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<(ConfirmAsk & { stale: boolean }) | null>(null);
  const [asked, setAsked] = useState<ConfirmAsk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armedFor, setArmedFor] = useState<ConfirmAsk | null>(null);
  const [busy, startConfirm] = useTransition();
  const showSpinner = useDelayedFlag(busy);
  const cancel = useRef<HTMLButtonElement>(null);

  // A new ask (a fresh "confirm-needed" reply from the screen) replaces what's shown; closing keeps the last counts
  // on screen while the dialog fades out.
  if (ask !== asked) {
    setAsked(ask);
    if (ask) {
      setShown({ ...ask, stale: false });
      setError(null);
    }
  }

  // Each new set of counts ignores clicks for its first 400 ms.
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setArmedFor(shown), CONFIRM_ARM_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  function confirm() {
    if (!shown || armedFor !== shown || busy) return;
    const { progressRevision } = shown;
    startConfirm(async () => {
      const result = await send(progressRevision).catch(() => null);
      startConfirm(() => {
        if (result?.ok) {
          onSaved(result.entry);
          onClose();
        } else if (result?.error === "confirm-needed") {
          const { tickCount, seasonRatingCount, progressRevision: revision } = result;
          setShown({ tickCount, seasonRatingCount, progressRevision: revision, stale: true });
          setError(null);
        } else {
          setError((result && failures[result.error]) ?? CANT_SAVE);
        }
      });
    });
  }

  // A reply that keeps the confirm open ends the busy state that disabled the focused action, which drops focus to
  // the page behind: put it back on Cancel. New counts start on Cancel too, like a fresh ask.
  useEffect(() => {
    if (busy || ask === null) return;
    const popup = cancel.current?.closest('[role="alertdialog"]');
    if (popup && (shown?.stale || !popup.contains(document.activeElement))) cancel.current?.focus();
  }, [busy, ask, shown]);

  // Tab and Shift+Tab wrap between the two actions at once. Base UI's focus guards move focus a frame later, so a
  // quick second Tab could land on the page behind (WCAG 2.4.3).
  function keepTabInside(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const actions = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const [first, last] = [actions[0], actions.at(-1)];
    if (!first || !last) return;
    const edge = event.shiftKey ? first : last;
    if (document.activeElement !== edge && actions.includes(document.activeElement as HTMLElement)) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }

  // Focus starts on Cancel, the safe choice. It gets there by script after a click, where :focus-visible stays off,
  // so both actions ring on any focus (WCAG 2.4.7).
  return (
    <AlertDialog open={ask !== null} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent initialFocus={cancel} onKeyDown={keepTabInside}>
        <AlertDialogHeader>
          <AlertDialogTitle>Move to Watchlist?</AlertDialogTitle>
          {shown?.stale && (
            <p role="alert" className="lib-confirm-stale">Your progress changed. Check the numbers and confirm again.</p>
          )}
          <AlertDialogDescription>{shown && countsLine(shown)}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="lib-alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel} disabled={busy} className={FOCUS_RING}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={busy}
            aria-busy={busy || undefined}
            className={cn(FOCUS_RING, "focus:outline-destructive")}
          >
            {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
            Move to Watchlist
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
