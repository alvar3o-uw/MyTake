"use client";

import { useEffect, useRef, useState, useTransition, type KeyboardEvent, type RefObject } from "react";
import type { updateEntryAction } from "@/app/actions/entries";
import { demoLookupMessage, useDemoEnded } from "@/app/_site/demo";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useDelayedFlag } from "./hooks";

type UpdateResult = Awaited<ReturnType<typeof updateEntryAction>>;
/** What a "confirm-needed" reply said: the counts the move deletes, whether the rating, take and
 *  favourites (F6 AC8) go too, and the revisions they belong to. */
export type ConfirmAsk = {
  tickCount: number; seasonRatingCount: number; episodeRatingCount?: number; clearsRating?: true; clearsTake?: true;
  clearsFavourites?: true; progressRevision: number; headerRevision: number;
};

/** The confirm's fields from a "confirm-needed" reply. */
export function confirmAsk(
  { tickCount, seasonRatingCount, episodeRatingCount, clearsRating, clearsTake, clearsFavourites, progressRevision, headerRevision }: ConfirmAsk,
): ConfirmAsk {
  return { tickCount, seasonRatingCount, episodeRatingCount, clearsRating, clearsTake, clearsFavourites, progressRevision, headerRevision };
}
export type WatchedAsk = { remaining: number | null };

const CONFIRM_ARM_MS = 400; // the confirm ignores clicks this long (craft.md's double-click Ban), as "Yes, delete"

const failures: Record<string, string> = {
  "title-unavailable": "TMDB isn't answering, so this show can't be checked. Try again in a minute.",
  "title-not-found": "TMDB no longer has this title.",
  "entry-not-found": "This entry was deleted. Close the panel to refresh.",
};
const CANT_SAVE = "Couldn't save. Check your connection and try again.";
export const FOCUS_RING = "focus:outline-2 focus:outline-solid focus:outline-offset-3 focus:outline-primary";

function plural(count: number, one: string, many: string, none: string) {
  if (count === 0) return none;
  return `${count} ${count === 1 ? one : many}`;
}

function countsLine({
  tickCount, seasonRatingCount, episodeRatingCount = 0, clearsRating, clearsTake, clearsFavourites,
}: ConfirmAsk) {
  if (tickCount === 0 && episodeRatingCount === 0 && seasonRatingCount === 0) {
    const fields = [clearsRating && "rating", clearsTake && "take"].filter(Boolean);
    const messages = [fields.length && `This deletes your ${fields.join(" and ")}.`, clearsFavourites && "Favourites are cleared."].filter(Boolean);
    return messages.join(" ") || "Nothing will be deleted.";
  }
  const ticks = plural(tickCount, "ticked episode", "ticked episodes", "no ticked episodes");
  const ratings = plural(seasonRatingCount, "season rating", "season ratings", "no season ratings");
  const episodes = episodeRatingCount > 0 ? `, ${plural(episodeRatingCount, "episode rating", "episode ratings", "")}` : "";
  const show = [clearsRating && "overall rating", clearsTake && "take"].filter(Boolean);
  const also = show.length ? ` Your ${show.join(" and ")} ${show.length > 1 ? "go" : "goes"} too.` : "";
  return `This deletes ${ticks}${episodes} and ${ratings}.${also}${clearsFavourites ? " Favourites are cleared." : ""}`;
}

export function useConfirmArmed(ask: object | null) {
  const [armedFor, setArmedFor] = useState<object | null>(null);
  useEffect(() => {
    if (!ask) return;
    const timer = setTimeout(() => setArmedFor(ask), CONFIRM_ARM_MS);
    return () => clearTimeout(timer);
  }, [ask]);
  return ask !== null && armedFor === ask;
}

// Base UI's focus guards move focus a frame later, so wrap Tab at once to keep a quick second Tab in the dialog.
export function keepTabInside(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  const actions = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  const [first, last] = [actions[0], actions.at(-1)];
  if (!first || !last) return;
  const edge = event.shiftKey ? first : last;
  if (document.activeElement !== edge && actions.includes(document.activeElement as HTMLElement)) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}

export function WatchedConfirm({ ask, returnFocus, onConfirm, onClose }: {
  ask: WatchedAsk | null;
  returnFocus?: RefObject<HTMLElement | null>;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const ended = useDemoEnded();
  const armed = useConfirmArmed(ask);
  const [shown, setShown] = useState(ask);
  if (ask && ask !== shown) setShown(ask); // keep the copy visible during the exit
  const remaining = shown?.remaining ?? null;
  const description = remaining === null ? "This ticks every remaining aired episode."
    : `This ticks the ${remaining} remaining aired ${remaining === 1 ? "episode" : "episodes"}.`;

  return (
    <AlertDialog open={ask !== null && !ended} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent initialFocus={cancel} finalFocus={returnFocus} onKeyDown={keepTabInside}>
        <AlertDialogHeader>
          <AlertDialogTitle>Mark as Watched?</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel} className={FOCUS_RING}>Cancel</AlertDialogCancel>
          <Button type="button" className={FOCUS_RING} onClick={() => {
            if (!armed) return;
            onClose();
            onConfirm();
          }}>
            Mark Watched
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The Watchlist confirm (AC7) describes the data the move deletes. OK sends the move again with both revisions
 *  (`send`); if either changed, the reply asks again with the current details. Cancel changes nothing. */
export function WatchlistConfirm({ ask, send, onSaved, onClose }: {
  ask: ConfirmAsk | null;
  send: (progressRevision: number, headerRevision: number) => Promise<UpdateResult>;
  onSaved: (entry: Extract<UpdateResult, { ok: true }>["entry"]) => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<(ConfirmAsk & { stale: boolean }) | null>(null);
  const [asked, setAsked] = useState<ConfirmAsk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const armed = useConfirmArmed(shown);
  const [busy, startConfirm] = useTransition();
  const showSpinner = useDelayedFlag(busy);
  const cancel = useRef<HTMLButtonElement>(null);
  const ended = useDemoEnded();

  // A new ask (a fresh "confirm-needed" reply from the screen) replaces what's shown; closing keeps the last counts
  // on screen while the dialog fades out.
  if (ask !== asked) {
    setAsked(ask);
    if (ask) {
      setShown({ ...ask, stale: false });
      setError(null);
    }
  }

  function confirm() {
    if (!shown || !armed || busy) return;
    const { progressRevision, headerRevision } = shown;
    startConfirm(async () => {
      const result = await send(progressRevision, headerRevision).catch(() => null);
      startConfirm(() => {
        if (result?.ok) {
          onSaved(result.entry);
          onClose();
        } else if (result?.error === "confirm-needed") {
          setShown({ ...confirmAsk(result), stale: true });
          setError(null);
        } else {
          setError(demoLookupMessage(result) ?? (result && failures[result.error]) ?? CANT_SAVE);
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

  // Focus starts on Cancel, the safe choice. It gets there by script after a click, where :focus-visible stays off,
  // so both actions ring on any focus (WCAG 2.4.7).
  return (
    <AlertDialog open={ask !== null && !ended} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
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
