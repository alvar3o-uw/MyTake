"use client";

import { useEffect, useState, useTransition } from "react";
import type { updateEntryAction } from "@/app/actions/entries";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Entry } from "@/lib/dal";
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

function plural(count: number, one: string, many: string, none: string) {
  if (count === 0) return none;
  return `${count} ${count === 1 ? one : many}`;
}

export function countsLine({ tickCount, seasonRatingCount }: Pick<ConfirmAsk, "tickCount" | "seasonRatingCount">) {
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

  return (
    <AlertDialog open={ask !== null} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Move to Watchlist?</AlertDialogTitle>
          {shown?.stale && (
            <p role="alert" className="lib-confirm-stale">Your progress changed. Check the numbers and confirm again.</p>
          )}
          <AlertDialogDescription>{shown && countsLine(shown)}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="lib-alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={confirm} disabled={busy} aria-busy={busy || undefined}>
            {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
            Move to Watchlist
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
