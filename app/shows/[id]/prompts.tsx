"use client";

import { useRef, useState, useTransition } from "react";
import { demoLookupMessage, useDemoEnded } from "@/app/_site/demo";
import type { setFavouriteSeasonAction } from "@/app/actions/entries";
import { FOCUS_RING, keepTabInside, useConfirmArmed } from "@/app/library/status-confirm";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { FavouriteEntry } from "./ratings";

/** What an untick's "confirm-needed" reply asks (AC4): its words and the repeat that carries the server's
 *  confirmation. */
export type UntickAsk = { title: string; description: string; confirm: () => void };

/** The untick confirm (AC4), the Watchlist confirm's look: "Untick S2E4?" with "Its rating 9.6 goes too.", or "Untick 6
 *  episodes?" with "3 ratings go too."; Untick sends the repeat (it ignores clicks for its first 400ms), Cancel changes
 *  nothing. Focus starts on Cancel and returns to the tick or action that asked. */
export function UntickConfirm({ ask, onClose }: { ask: UntickAsk | null; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const ended = useDemoEnded();
  const armed = useConfirmArmed(ask);
  const [shown, setShown] = useState(ask);
  if (ask && ask !== shown) setShown(ask); // keep the words while the dialog fades out
  return (
    <AlertDialog open={ask !== null && !ended} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent initialFocus={cancel} onKeyDown={keepTabInside}>
        <AlertDialogHeader>
          <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
          <AlertDialogDescription>{shown?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel} className={FOCUS_RING}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            className={cn(FOCUS_RING, "focus:outline-destructive")}
            onClick={() => {
              if (!armed || !ask) return;
              onClose();
              ask.confirm();
            }}
          >
            Untick
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type SeasonTie = { seasons: { seasonNumber: number; tmdbSeasonId: number }[]; progressRevision: number };
type PickResult = Awaited<ReturnType<typeof setFavouriteSeasonAction>>;

const seasonList = (numbers: number[]) =>
  numbers.length < 2 ? String(numbers[0]) : `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;

/** The tie prompt (AC7): a season rating that ties the top one with no favourite season set asks which is the
 *  favourite, a button per season and "Not Now" (which saves nothing). The pick carries the tie's progress revision;
 *  if that revision is stale, the prompt closes and the season stars remain available. */
export function TiePrompt({ tie, pick, onSaved, onFailed, onClose }: {
  tie: SeasonTie | null;
  pick: (season: SeasonTie["seasons"][number], progressRevision: number) => Promise<PickResult | null>;
  onSaved: (entry: FavouriteEntry) => void;
  onFailed: (result: Extract<PickResult, { ok: false }>) => void;
  onClose: (progressRevision: number) => void;
}) {
  const notNow = useRef<HTMLButtonElement>(null);
  const ended = useDemoEnded();
  const [shown, setShown] = useState(tie);
  const [error, setError] = useState<{ progressRevision: number; message: string } | null>(null);
  const [busy, startPick] = useTransition();
  if (tie && tie !== shown) {
    setShown(tie);
    setError(null);
  }
  const numbers = shown?.seasons.map(({ seasonNumber }) => seasonNumber) ?? [];

  function choose(season: SeasonTie["seasons"][number]) {
    if (!shown || busy) return;
    const { progressRevision } = shown;
    startPick(async () => {
      const result = await pick(season, progressRevision).catch(() => null);
      startPick(() => {
        const limited = demoLookupMessage(result);
        if (result?.ok) {
          onSaved(result.entry);
          onClose(progressRevision);
        } else if (limited) {
          setError({ progressRevision, message: limited });
        } else if (result) {
          onFailed(result);
          onClose(progressRevision);
        } else setError({ progressRevision, message: "Couldn't save. Check your connection and try again." });
      });
    });
  }

  return (
    <AlertDialog open={tie !== null && !ended} onOpenChange={(open) => {
      if (!open && !busy && tie) onClose(tie.progressRevision);
    }}>
      <AlertDialogContent initialFocus={notNow} onKeyDown={keepTabInside}>
        <AlertDialogHeader>
          <AlertDialogTitle>Seasons {seasonList(numbers)} share your top rating.</AlertDialogTitle>
          <AlertDialogDescription>Which is your favourite?</AlertDialogDescription>
          {error && error.progressRevision === shown?.progressRevision &&
            <p role="alert" className="lib-confirm-stale">{error.message}</p>}
        </AlertDialogHeader>
        <AlertDialogFooter className="show-tie-actions">
          {shown?.seasons.map((season) => (
            <Button key={season.tmdbSeasonId} variant="outline" className={FOCUS_RING} disabled={busy}
              aria-busy={busy || undefined} onClick={() => choose(season)}>
              Season {season.seasonNumber}
            </Button>
          ))}
          <AlertDialogCancel ref={notNow} disabled={busy} className={FOCUS_RING}>Not Now</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
