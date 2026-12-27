"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent, type KeyboardEvent } from "react";
import {
  addEntryAction, deleteEntryAction, saveShowEditsAction, updateEntryAction,
} from "@/app/actions/entries";
import type { LibrarySearchParams } from "@/lib/library-query";
import { Glide } from "@/components/glide";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Entry } from "@/lib/dal";
import { formatRating } from "@/lib/rating-input";
import type { CatalogTitle } from "@/lib/tmdb";
import { cn } from "@/lib/utils";
import {
  CAUGHT_UP_ERROR, Poster, QuoteMark, RATING_ERROR, ratingProblem, StatusIcon, statuses, titleMeta, UNAVAILABLE,
  type Status,
} from "./badges";
import { useDelayedFlag, useExpiring, useWide } from "./hooks";
import { useHold } from "./use-hold";
import { ShowHandle } from "./show-handle";
import type { LibraryItem } from "./types";
import { confirmAsk, WatchedConfirm, WatchlistConfirm, type ConfirmAsk, type WatchedAsk } from "./status-confirm";

export type PanelContent = { kind: "add"; title: CatalogTitle } | { kind: "edit"; item: LibraryItem };
/** Where an added title landed: its page in the current view, or (`hidden`) in every title under the same sort. */
export type Placement = { hidden: boolean; page: number };
type SaveResult =
  | Awaited<ReturnType<typeof addEntryAction>>
  | (Awaited<ReturnType<typeof updateEntryAction>> & { placement?: undefined })
  | { ok: false; error: "save-failed" };

const TAKE_LIMIT = 500;
const CONFIRM_ARM_MS = 400; // "Yes, delete" ignores clicks this long (craft.md's double-click Ban)

const messages = {
  rating: RATING_ERROR,
  take: "Keep it under 500 characters",
  "save-failed": "Couldn't save. Check your connection and try again.",
  "delete-failed": "Couldn't delete. Check your connection and try again.",
  "invalid-input": RATING_ERROR,
  "title-unavailable": "TMDB isn't answering, so this title can't be checked. Try again in a minute.",
  "title-not-found": "TMDB no longer has this title.",
  "entry-not-found": "This entry was deleted. Close the panel to refresh.",
  "caught-up": CAUGHT_UP_ERROR,
  "on-watchlist": "This show is on your Watchlist now. Close the panel to refresh.",
} as const;

const TABBABLE = "button, input, textarea, select, a[href], [tabindex]";

/** Tab and Shift+Tab wrap inside the panel, so focus never lands on Base UI's focus guards between the ends. */
function wrapTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab") return;
  const panel = event.currentTarget;
  const stops = Array.from(panel.querySelectorAll<HTMLElement>(TABBABLE))
    .filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled);
  if (stops.length === 0) return;
  const active = document.activeElement;
  const atEdge = event.shiftKey ? active === stops[0] || active === panel : active === stops.at(-1);
  if (!atEdge) return;
  event.preventDefault();
  (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
}

export function contentKey(content: PanelContent) {
  return content.kind === "edit" ? content.item.id : `${content.title.mediaType}-${content.title.id}`;
}

/** One panel for adding and editing an entry (Q52): a drawer from the right, or a bottom sheet on phones.
 *  `instant`: opened from the keyboard (or the URL), so it appears without motion. `returnFocus`: where focus goes
 *  on close (the card that opened it, or the Add field). */
export function EntryPanel({
  open, away, content, instant, returnFocus, onClose, onClosed, onSaved, onDeleted, search,
}: {
  open: boolean;
  /** The route was left (hidden by Next's <Activity>) and the panel hasn't opened since: it isn't drawn (AC12). */
  away: boolean;
  content: PanelContent | null;
  instant: boolean;
  returnFocus: () => HTMLElement | null;
  onClose: () => void;
  /** The panel has finished closing (its exit over, unmounted). */
  onClosed: () => void;
  onSaved: (entry: Entry, content: PanelContent, placement: Placement | null) => void;
  onDeleted: (id: string) => void;
  search?: LibrarySearchParams;
}) {
  const wide = useWide();
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      onOpenChangeComplete={(next) => { if (!next) onClosed(); }}
      swipeDirection={wide ? "right" : "down"}
    >
      <DrawerContent
        className="data-[swipe-axis=x]:max-w-[calc(100vw-2rem)]"
        data-instant={instant || away || undefined}
        data-away={away || undefined}
        onKeyDown={wrapTab}
        finalFocus={() => returnFocus() ?? true}
      >
        {content && (
          <EntryForm
            key={contentKey(content)}
            content={content}
            instant={instant}
            onClose={onClose}
            onSaved={onSaved}
            onDeleted={onDeleted}
            search={search}
          />
        )}
      </DrawerContent>
    </Drawer>
  );
}

function EntryForm({ content, instant, onClose, onSaved, onDeleted, search }: {
  content: PanelContent;
  instant: boolean;
  onClose: () => void;
  onSaved: (entry: Entry, content: PanelContent, placement: Placement | null) => void;
  onDeleted: (id: string) => void;
  search?: LibrarySearchParams;
}) {
  const id = useId();
  const editing = content.kind === "edit" ? content.item : null;
  const title = content.kind === "add" ? content.title : content.item.title;
  const [status, setStatus] = useState<Status>(editing?.status ?? "watched"); // Watched picked when adding (Q40)
  const [rating, setRating] = useState(editing?.rating == null ? "" : formatRating(editing.rating));
  const [take, setTake] = useState(editing?.take ?? "");
  const [errors, setErrors] = useState<{ rating?: string; take?: string; form?: string }>({});
  const [saving, startSave] = useTransition();
  const [ask, setAsk] = useState<ConfirmAsk | null>(null); // the Watchlist confirm's counts (AC7)
  const [watchedAsk, setWatchedAsk] = useState<WatchedAsk | null>(null);
  const showSpinner = useDelayedFlag(saving);
  // Watching refused on a caught-up show: the reason leaves after 3 s (AC12).
  const refusalLeaving = useExpiring(errors.form === CAUGHT_UP_ERROR ? errors : null,
    () => setErrors((current) => (current.form === CAUGHT_UP_ERROR ? { ...current, form: undefined } : current)));
  const ratingRef = useRef<HTMLInputElement>(null);
  const takeRef = useRef<HTMLTextAreaElement>(null);
  const takeLength = Array.from(take).length;

  // The show page can change this entry while the panel stays open (Back comes back to it): follow the entry in every
  // field not edited here (dogfood ISSUE-001, review M5); what was picked or typed here stays until it's saved, and
  // a show's save sends only that (`saveEdit`, F5b review M1).
  const [touched, setTouched] = useState({ status: false, rating: false, take: false });
  const [last, setLast] = useState(editing);
  if (editing && last && editing !== last) {
    setLast(editing);
    if (!touched.status && editing.status !== last.status) setStatus(editing.status);
    if (!touched.rating && editing.rating !== last.rating) {
      setRating(editing.rating == null ? "" : formatRating(editing.rating));
    }
    if (!touched.take && editing.take !== last.take) setTake(editing.take ?? "");
  }
  const edit = (name: keyof typeof touched) => setTouched((current) => ({ ...current, [name]: true }));

  // A Watchlist entry has no rating or take (Q5, P8): Watchlist hides both and a save sends neither, while what was
  // typed or saved stays for a switch back until the panel is saved (AC11h).
  function pickStatus(next: Status) {
    edit("status");
    setStatus(next);
    if (next === "watchlist") setErrors((current) => ({ ...current, rating: undefined, take: undefined }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const problems = {
      rating: status === "watchlist" ? undefined : ratingProblem(rating),
      take: status !== "watchlist" && (takeLength > TAKE_LIMIT || take.includes("\0")) ? messages.take : undefined,
    };
    setErrors(problems);
    if (problems.rating) return ratingRef.current?.focus();
    if (problems.take) return takeRef.current?.focus();

    if (editing?.mediaType === "tv" && editing.status !== "watched" && touched.status && status === "watched") {
      setWatchedAsk({ remaining: null }); // the library has no aired episode count
      return;
    }
    save();
  }

  function save() {
    startSave(async () => {
      let result: SaveResult | null;
      try {
        result = await (content.kind === "add" ? addEntryAction(fields(), search) : saveEdit(content.item));
      } catch {
        result = { ok: false, error: "save-failed" };
      }
      if (!result) return onClose(); // nothing touched: nothing to write
      // A save closes the panel at once, with its cards changed in the same commit (the URL's entry, which closes it,
      // updates outside any transition, and the refreshed page, held in the router's transition, comes after). A
      // failure joins the transition (updates after an await join it only when wrapped), so the error and the button
      // leaving its busy state show together.
      if (result.ok) return onSaved(result.entry, content, result.placement ?? null);
      if (result.error === "confirm-needed") {
        return startSave(() => setAsk(confirmAsk(result)));
      }
      const message = "message" in result ? result.message : messages[result.error];
      startSave(() => setErrors({ form: message }));
    });
  }

  /** A show's panel can outlive changes made on its show page, so apply its touched fields together. */
  async function saveEdit(item: LibraryItem): Promise<SaveResult | null> {
    if (item.mediaType !== "tv") return updateEntryAction(fields());
    if (status === "watchlist") return touched.status ? updateEntryAction(fields()) : null;
    if (!touched.status && !touched.rating && !touched.take) return null;

    const form = new FormData();
    form.set("id", item.id);
    if (touched.status) form.set("status", status);
    if (touched.rating) form.set("rating", rating.trim());
    if (touched.take) form.set("take", take);
    return saveShowEditsAction(form);
  }

  function fields(forStatus: Status = status) {
    const form = new FormData();
    if (content.kind === "add") {
      form.set("mediaType", content.title.mediaType);
      form.set("tmdbId", String(content.title.id));
    } else {
      form.set("id", content.item.id);
    }
    form.set("status", forStatus);
    // A Watchlist entry has no rating or take (Q5, P8); the hidden ones stay in the form for a switch back.
    if (forStatus !== "watchlist") {
      form.set("rating", rating.trim());
      form.set("take", take);
    }
    return form;
  }

  /** The confirmed move to Watchlist, sent with the revisions its details belong to; always Watchlist, whatever the
   * entry did meanwhile (closing verify V-1). */
  function sendConfirmed(progressRevision: number, headerRevision: number) {
    const form = fields("watchlist");
    form.set("progressRevision", String(progressRevision));
    form.set("headerRevision", String(headerRevision));
    return updateEntryAction(form);
  }

  return (
    <form className="lib-panel" onSubmit={submit} noValidate data-handle={editing?.mediaType === "tv" || undefined}>
      <DrawerClose
        render={<Button variant="ghost" size="icon" className="lib-close" aria-label="Close" />}
      >
        <X aria-hidden="true" className="size-5" />
      </DrawerClose>

      <div className="lib-panel-head">
        <Poster url={title?.posterUrl} sizes="112px" name={title?.name} className="lib-panel-poster" />
        <div>
          <DrawerTitle className="lib-panel-title">{title?.name ?? UNAVAILABLE}</DrawerTitle>
          {title && <p className="lib-panel-meta">{titleMeta(title)}</p>}
        </div>
      </div>

      <div className="lib-fields">
        <div className="lib-field">
          <span id={`${id}-status`} className="lib-label">Status</span>
          <ToggleGroup
            aria-labelledby={`${id}-status`}
            value={[status]}
            onValueChange={(value) => { if (value[0]) pickStatus(value[0] as Status); }}
            className="lib-segments"
            spacing={1}
            disabled={saving}
          >
            {statuses.map(({ value, label }) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className={cn("lib-segment", `lib-${value}`)}
                // Base UI's composite starts its Tab stop on the item marked active (as Tabs and Radio do).
                data-composite-item-active={value === status ? "" : undefined}
              >
                <StatusIcon status={value} />
                {label}
              </ToggleGroupItem>
            ))}
            <Glide pick={status} />
          </ToggleGroup>
        </div>

        {status !== "watchlist" && (
          <div className="lib-field">
            <Label htmlFor={`${id}-rating`} className="lib-label">Rating</Label>
            <div className="lib-rating-row">
              <Input
                ref={ratingRef}
                id={`${id}-rating`}
                name="rating"
                inputMode="decimal"
                autoComplete="off"
                placeholder="9.4"
                value={rating}
                readOnly={saving}
                onChange={(event) => { edit("rating"); setRating(event.target.value); }}
                aria-invalid={errors.rating ? true : undefined}
                aria-describedby={errors.rating ? `${id}-rating-error` : `${id}-rating-hint`}
                className="lib-rating-input"
              />
              <span id={`${id}-rating-hint`} className="lib-hint-text">0.0 to 10.0, optional</span>
            </div>
            {errors.rating && <p id={`${id}-rating-error`} className="lib-field-error">{errors.rating}</p>}
          </div>
        )}

        {status !== "watchlist" && (
          <div className="lib-field">
            <Label htmlFor={`${id}-take`} className="lib-label">Your Take</Label>
            <div className="lib-take-box">
              <QuoteMark className="lib-take-quote" />
              <Textarea
                ref={takeRef}
                id={`${id}-take`}
                name="take"
                placeholder="What stayed with you?"
                value={take}
                readOnly={saving}
                onChange={(event) => { edit("take"); setTake(event.target.value); }}
                aria-invalid={errors.take ? true : undefined}
                aria-describedby={`${id}-take-count${errors.take ? ` ${id}-take-error` : ""}`}
                className="lib-take-input"
              />
            </div>
            <span id={`${id}-take-count`} className="lib-counter" data-over={takeLength > TAKE_LIMIT || undefined}>
              {takeLength}/{TAKE_LIMIT}
            </span>
            {errors.take && <p id={`${id}-take-error`} className="lib-field-error">{errors.take}</p>}
          </div>
        )}
      </div>

      <div className="lib-footer">
        {errors.form && <p role="alert" className="lib-alert" data-leaving={refusalLeaving || undefined}>{errors.form}</p>}
        <Button type="submit" disabled={saving} aria-busy={saving || undefined}>
          {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
          {editing ? "Save Changes" : "Add to Library"}
        </Button>
        {editing && <DeleteControl id={editing.id} locked={saving} onDeleted={onDeleted} />}
      </div>

      {editing?.mediaType === "tv" && <ShowHandle item={editing} bounce={!instant} />}
      <WatchedConfirm ask={watchedAsk} onConfirm={save} onClose={() => setWatchedAsk(null)} />
      {editing && (
        <WatchlistConfirm
          ask={ask}
          send={sendConfirmed}
          onSaved={(entry) => onSaved(entry, content, null)}
          onClose={() => setAsk(null)}
        />
      )}
    </form>
  );
}

/** Holding Delete for a second deletes, the button filling as it's held; a quick press does nothing. The keyboard and
 *  a screen reader, which can't hold, are asked in place (Q42): Cancel takes Delete's spot, and "Yes, delete" ignores
 *  clicks for its first 400 ms. */
function DeleteControl({ id, locked, onDeleted }: { id: string; locked: boolean; onDeleted: (id: string) => void }) {
  const questionId = useId();
  const [confirming, setConfirming] = useState(false);
  const [armed, setArmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [deleting, startDelete] = useTransition();
  const showSpinner = useDelayedFlag(deleting);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);

  // The button that was pressed goes away, so focus moves to the one now in its spot (Cancel, then Delete again).
  useEffect(() => {
    if (toggled.current) (confirming ? cancelRef : deleteRef).current?.focus();
  }, [confirming]);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setArmed(true), CONFIRM_ARM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  // The held button was disabled while it deleted, which drops focus: a failure puts it back. The message above it
  // pushes it down, on phones under the Open Show bar, so it is brought back into view for the next try.
  useEffect(() => {
    if (!failed || deleting || confirming) return;
    deleteRef.current?.focus({ preventScroll: true });
    deleteRef.current?.scrollIntoView({ block: "nearest" });
  }, [failed, deleting, confirming]);

  function cancel() {
    toggled.current = true;
    setFailed(false);
    setConfirming(false);
    setArmed(false);
  }

  const { holding, handlers } = useHold({
    onHeld: () => { if (!locked) remove(); },
    onKey: () => {
      toggled.current = true;
      setFailed(false);
      setConfirming(true);
    },
  });

  function remove() {
    if (deleting) return;
    const form = new FormData();
    form.set("id", id);
    startDelete(async () => {
      const gone = await deleteEntryAction(form).then(
        (result) => result.ok || result.error === "entry-not-found",
        () => false,
      );
      if (gone) return onDeleted(id); // at once, as a save's outcome
      startDelete(() => setFailed(true));
    });
  }

  const failure = failed && <p role="alert" className={cn("lib-alert", "lib-question")}>{messages["delete-failed"]}</p>;

  if (!confirming) {
    return (
      <div className="lib-delete-row">
        {failure}
        <Button
          type="button"
          ref={deleteRef}
          variant="outline-destructive"
          className="lib-hold"
          data-hold={holding ? "on" : deleting ? "done" : undefined}
          disabled={locked || deleting}
          aria-busy={deleting || undefined}
          {...handlers}
        >
          Hold to Delete
          <span className="lib-hold-fill" aria-hidden="true">
            {showSpinner ? <Spinner role="presentation" aria-label={undefined} /> : "Hold to Delete"}
          </span>
        </Button>
      </div>
    );
  }

  return (
    <div className="lib-delete-row" role="group" aria-labelledby={questionId}>
      {failure}
      <p id={questionId} className="lib-question">Delete this entry?</p>
      <Button ref={cancelRef} type="button" variant="outline" onClick={cancel} disabled={deleting}>Cancel</Button>
      <Button type="button" variant="destructive" onClick={() => { if (armed) remove(); }} disabled={deleting} aria-busy={deleting || undefined}>
        {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
        Yes, Delete
      </Button>
    </div>
  );
}
