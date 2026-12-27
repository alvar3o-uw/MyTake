"use client";

import { useRouter } from "next/navigation";
import {
  Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useOptimistic, useRef, useState, useSyncExternalStore,
  useTransition, ViewTransition, type MouseEvent,
} from "react";
import { Notice, SiteFooter, SitePage } from "@/app/_site/chrome";
import { useDemoEnded } from "@/app/_site/demo";
import type { Entry } from "@/lib/dal";
import {
  parseLibraryQuery, serializeLibraryQuery, type LibraryQuery, type LibrarySearchParams,
} from "@/lib/library-query";
import { AddSearch, type Lookup } from "./add-search";
import { headText, LibraryControls, plainClick } from "./controls";
import { EntryList, filtered, LibrarySkeleton, ListBoundary, type OpenEntry } from "./entry-list";
import { contentKey, EntryPanel, type PanelContent, type Placement } from "./entry-panel";
import { pulseRing } from "./pop";
import { SignedInTop } from "./signed-in-top";
import type { LibraryItem, LibraryView, SearchResult } from "./types";
import "./library.css";

// The open entry lives in the URL (?entry=<id>, beside the list's keys), so a reload or a new tab opens it again.
const urlListeners = new Set<() => void>();

function subscribeUrl(onChange: () => void) {
  urlListeners.add(onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    urlListeners.delete(onChange);
    window.removeEventListener("popstate", onChange);
  };
}

const urlParams = () => new URLSearchParams(window.location.search);

function entryInUrl() {
  return urlParams().get("entry");
}

function setEntryInUrl(id: string | null) {
  const params = urlParams();
  if (id) params.set("entry", id);
  else params.delete("entry");
  window.history.replaceState(null, "", params.size ? `/library?${params}` : "/library");
  for (const onChange of urlListeners) onChange();
}

type Resolved = { view: LibraryView; query: LibraryQuery };
/** `readKey` and `shownKey`: the filters and sort of the last page read, and of the last view shown (read or failed). */
type Settled = { resolved: Resolved | null; failed: boolean; changed: boolean; readKey: string | null; shownKey: string | null };

/** The view's filters and sort, without its page: a change of these is announced. */
const listKey = (query: LibraryQuery) => serializeLibraryQuery({ ...query, page: 1 });

/** A filter or sort change crossfades the list (F5b AC11g): the navigation carries this transition type, which the
 *  list's `<ViewTransition>` answers with `lib-crossfade` (150ms, library.css). None under reduced motion. */
const CROSSFADE = "library-list";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The current page and the view it answers, kept while a refreshed page loads. `failed`: the last page asked for
 *  couldn't be read, and none has been read since (the list area shows the failure; see `ListBoundary`). `changed`:
 *  this page's filters or sort differ from the last page read's, or from a view that failed since (so Back to the
 *  last good view counts, and a retry of the same view doesn't); never on the first page read. */
function useResolved(library: Promise<LibraryView> | null, query: LibraryQuery) {
  const [settled, setSettled] = useState<Settled>({
    resolved: null, failed: false, changed: false, readKey: null, shownKey: null,
  });
  useEffect(() => {
    let live = true;
    const key = listKey(query);
    library?.then(
      (view) => {
        if (!live) return;
        setSettled(({ readKey, shownKey }) => ({
          resolved: { view, query },
          failed: false,
          changed: readKey !== null && (key !== readKey || key !== shownKey),
          readKey: key,
          shownKey: key,
        }));
      },
      () => {
        if (live) setSettled((last) => ({ ...last, failed: true, shownKey: key }));
      },
    );
    return () => {
      live = false;
    };
  }, [library, query]);
  return settled;
}

const sameTitle = (a: { mediaType: string; tmdbId: number }, mediaType: string, tmdbId: number) =>
  a.mediaType === mediaType && a.tmdbId === tmdbId;

/** The list's row holds what was saved here. */
const caughtUp = (row: LibraryItem, saved: LibraryItem) =>
  row.id === saved.id && row.status === saved.status && row.rating === saved.rating && row.take === saved.take;

/** Whether an entry's status and rating pass a view's status and Unrated filters (its medium can't change). */
const inFilters = (item: LibraryItem, { status, unrated }: LibraryQuery) =>
  (!status || item.status === status) && (!unrated || (item.status !== "watchlist" && item.rating === null));

/** The URL's keys beyond the view's own, minus the open entry: what links carry along (`verified=1`, say). */
function otherKeys(search: LibrarySearchParams | undefined) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search ?? {})) {
    if (key === "entry" || value === undefined) continue;
    for (const one of [value].flat()) params.append(key, one);
  }
  return params;
}

const unfiltered = (query: LibraryQuery): LibraryQuery => ({ ...query, medium: null, status: null, unrated: false });

/** The item or title a panel shows. */
const source = (content: PanelContent | null) => content && (content.kind === "edit" ? content.item : content.title);

// After the panel closes, a card may sit where Save, Add or Close was: ignore pointer clicks on cards this long, so
// a double click can't open it (craft.md's Ban on controls left under the pointer).
const CARD_GUARD_MS = 400;

/** The show lines a card keeps after a save here: beside a take only one, a favourite before a top-rated line (the
 *  server's rule, showCardExtras in lib/dal.ts); the refreshed list then has its own. */
function extrasBeside(take: string | null, extras: LibraryItem["showExtras"]) {
  if (!take || !extras) return extras;
  const one = extras.find(({ kind }) => kind === "favourite-episode" || kind === "favourite-season") ?? extras[0];
  return one ? [one] : [];
}

/** "Added <title> · page N" after an add, for the view it was added from (`at`); a list change ends it. */
type AddNotice = { name: string; placement: Placement | null; at: string };

/** The signed-in library. The static shell renders while the server checks the session. */
export function LibraryScreen({ library, search }: {
  library: Promise<LibraryView> | null;
  search?: LibrarySearchParams;
}) {
  const router = useRouter();
  const query = useMemo(() => parseLibraryQuery(search ?? {}), [search]);
  const urlKeys = useMemo(() => otherKeys(search), [search]); // links keep these (`verified=1`, say)
  const [controlsQuery, showControlsQuery] = useOptimistic(query); // the controls show a pick while it loads
  const [, startNavigation] = useTransition();
  const { resolved, failed, changed } = useResolved(library, query);
  const list = resolved?.view.items;
  const linked = resolved?.view.linkedEntry;
  const [added, setAdded] = useState<LibraryItem[]>([]); // saved here, before the refreshed list has them
  const [removed, setRemoved] = useState<string[]>([]); // deleted here: wins over a list or a reply from before
  const [adding, setAdding] = useState<SearchResult | null>(null);
  const [announcement, setAnnouncement] = useState(""); // the head, once a new filter or sort's page is in
  const [notice, setNotice] = useState<AddNotice | null>(null);
  const [adds, setAdds] = useState(0); // adds saved here: each one clears the Add field
  const entryId = useSyncExternalStore(subscribeUrl, entryInUrl, () => null);
  const addInput = useRef<HTMLInputElement>(null);
  // The list, or the empty message in its place: focus goes there after a page jump or a retry.
  const listStart = useRef<HTMLElement | null>(null);
  const markListStart = useCallback((node: HTMLElement | null) => {
    listStart.current = node;
  }, []);
  const jumped = useRef(false); // a page jump: focus goes to the list once its page is in
  const opener = useRef<HTMLElement | null>(null); // where focus returns when the panel closes
  const openKey = useRef<string | null>(null); // what the open panel shows, for saves and deletes that end later
  const cardsIgnoredUntil = useRef(0);
  const pulse = useRef<string | null>(null); // the entry an edit was just saved to: its card's score ring pulses once
  const [instant, setInstant] = useState(true); // a panel opened by the URL or the keyboard appears without motion
  // Next keeps a route that's left in a hidden <Activity> (preserving-ui-state.md). As the route hides, the panel is
  // marked away (no motion) and an add closes; coming back, the panel shows again at once if the URL still holds its
  // entry (browser Back to it, drafts kept), and otherwise closes undrawn, so ← Library, the logo or Back from
  // /account never show it open or closing (AC12). The mark clears once it has closed, or on the next open or close.
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    return () => {
      setAway(true);
      setInstant(true);
      setAdding(null);
    };
  }, []);

  // A new filter or sort (from the controls, a link, Back or Forward) clears the status line, so its head is said
  // once its page is in, even when it reads the same as the last.
  const [listSeen, setListSeen] = useState(() => listKey(query));
  if (listKey(query) !== listSeen) {
    setListSeen(listKey(query));
    setAnnouncement("");
  }

  // What was saved here wins until the next page is read (the refresh after the save); from then on the server wins,
  // whether the entry is on that page or not, and over a linked entry too. A new filter or sort's page announces the
  // head once.
  const [viewSeen, setViewSeen] = useState(resolved);
  if (resolved !== viewSeen) {
    setViewSeen(resolved);
    setAdded([]);
    if (resolved && changed) setAnnouncement(headText(resolved.view.total, resolved.query.sort));
  }
  // The after-add notice lasts until the view changes (a filter, the sort, a page) or the next add replaces it.
  if (notice && notice.at !== serializeLibraryQuery(query)) setNotice(null);

  const known = (match: (item: LibraryItem) => boolean) =>
    added.find(match) ?? list?.find(match) ?? (linked && match(linked) ? linked : undefined);

  const editing = entryId && !removed.includes(entryId) ? known((item) => item.id === entryId) : undefined;
  const current: PanelContent | null = editing
    ? { kind: "edit", item: editing }
    : adding ? { kind: "add", title: adding } : null;

  // The open panel always shows the newest item (its fields keep what's typed: the form is keyed by entry), and
  // keeps the last content on screen while it plays its exit.
  const [shown, setShown] = useState<PanelContent | null>(current);
  if (current && source(current) !== source(shown)) setShown(current);
  useEffect(() => {
    openKey.current = current && contentKey(current);
  });

  // Once the card shows what was saved. A card the save took off this page has no ring to pulse.
  useEffect(() => {
    if (!pulse.current) return;
    pulseRing(document.querySelector(`[data-entry="${CSS.escape(pulse.current)}"] .lib-score`));
    pulse.current = null;
  });

  // The server answers a page past the end with the last page (after deleting the last page's only entry, say):
  // bring the URL's page in line, so the URL, the pager and the list agree.
  useEffect(() => {
    if (!resolved || resolved.view.page === resolved.query.page) return;
    router.replace(serializeLibraryQuery({ ...resolved.query, page: resolved.view.page }, urlParams()), { scroll: false });
  }, [resolved, router]);

  // After a page jump or a retry, focus goes to the start of the new page's list (or the empty message in its place),
  // with its top in view.
  useEffect(() => {
    if (!resolved || !jumped.current) return;
    jumped.current = false;
    listStart.current?.focus({ preventScroll: true });
    listStart.current?.scrollIntoView({ block: "start" });
  }, [resolved]);

  /** Shows another view: a filter or the sort (`next`, keeping the URL's other keys), or a page link (`href`). */
  function navigate(href: string, next: LibraryQuery, jump: boolean) {
    jumped.current = jump;
    const crossfade = listKey(next) !== listKey(query) && !reducedMotion();
    startNavigation(() => {
      showControlsQuery(next);
      router.push(href, crossfade ? { scroll: false, transitionTypes: [CROSSFADE] } : { scroll: false });
    });
  }

  const change = (next: LibraryQuery, jump = false) => navigate(serializeLibraryQuery(next, urlParams()), next, jump);
  const jump = (href: string) => navigate(href, parseLibraryQuery(new URL(href, window.location.origin).searchParams), true);

  const lookup: Lookup = (result) => {
    const entry = known((item) => sameTitle(item, result.mediaType, result.id) && !removed.includes(item.id)) ?? null;
    // The search also knows entries this tab hasn't seen (added in another tab), unless this tab deleted it since.
    const loggedElsewhere = result.logged && !(result.entryId && removed.includes(result.entryId));
    return { logged: entry !== null || loggedElsewhere, entry };
  };

  function pick(result: SearchResult, byKeyboard: boolean) {
    setAway(false);
    opener.current = addInput.current;
    setInstant(byKeyboard);
    const { logged, entry } = lookup(result);
    const id = entry?.id ?? result.entryId;
    if (logged && id) {
      if (list?.some((item) => item.id === id)) return setEntryInUrl(id);
      const params = urlParams();
      params.set("entry", id);
      return router.replace(serializeLibraryQuery(parseLibraryQuery(search ?? params), params), { scroll: false });
    }
    setAdding(result);
  }

  const openCard: OpenEntry = (item, byKeyboard, card) => {
    if (!byKeyboard && Date.now() < cardsIgnoredUntil.current) return;
    opener.current = card;
    setAway(false);
    setInstant(byKeyboard);
    setEntryInUrl(item.id);
  };

  function close() {
    setAway(false);
    cardsIgnoredUntil.current = Date.now() + CARD_GUARD_MS;
    setAdding(null);
    if (entryInUrl()) setEntryInUrl(null);
  }

  // A save or delete that ends after its panel moved on (closed, or showing another entry) leaves that panel be.
  function saved(entry: Entry, content: PanelContent, placement: Placement | null) {
    const { id, mediaType, tmdbId, status, rating, take } = entry;
    const title = content.kind === "add" ? content.title : content.item.title;
    // A show's progress and hint stay with an unchanged status until the refreshed page has them (a status change
    // clears the hint, and progress shows on Watching only).
    const before = content.kind === "edit" && content.item.status === status ? content.item : null;
    const item: LibraryItem = {
      id, mediaType, tmdbId, status, rating, take, title, progress: before?.progress ?? null,
      progressLabel: before?.progressLabel ?? null, showExtras: extrasBeside(take, before?.showExtras),
    };
    setAdded((items) => [...items.filter((other) => other.id !== id), item]);
    if (content.kind === "add") {
      setNotice({ name: content.title.name, placement, at: serializeLibraryQuery(query) });
      setAdds((count) => count + 1);
    } else if (!caughtUp(content.item, item)) { // a save that changed nothing has nothing to show
      pulse.current = id;
    }
    if (openKey.current === contentKey(content)) close();
  }

  function deleted(id: string) {
    setAdded((items) => items.filter((item) => item.id !== id));
    setRemoved((ids) => [...ids, id]);
    if (openKey.current !== id) return;
    opener.current = addInput.current; // its card is going away
    close();
  }

  /** The card for a row of this page: with the values saved here until a refreshed page has them, or none when this
   *  tab deleted its entry, saved it out of this view's filters, or changed its rating on a sort by rating that spans
   *  pages (it may belong on another page). */
  function present(row: LibraryItem, pageCount: number) {
    if (removed.includes(row.id)) return null;
    const mine = added.find((item) => item.id === row.id);
    if (!mine || caughtUp(row, mine)) return row;
    const moved = !inFilters(mine, query) || (query.sort === "rating" && pageCount > 1 && mine.rating !== row.rating);
    return moved ? null : mine;
  }

  // Try again re-reads the requested view; focus then goes to its list (or the empty message), as after a page jump.
  function retry() {
    jumped.current = true;
    router.refresh();
  }

  const demoEnded = useDemoEnded();
  const panelOpen = current !== null && !demoEnded;
  const emptyLibrary = !failed && resolved?.view.total === 0 && !filtered(resolved.query);

  return (
    <SitePage>
      <SignedInTop here="/library" inert={panelOpen}>
        <AddSearch inputRef={addInput} lookup={lookup} onPick={pick} shell={library === null} cleared={adds} />
      </SignedInTop>

      <main className="lib-main" inert={panelOpen}>
        {notice ? (
          <AddedNotice
            notice={notice}
            query={query}
            urlKeys={urlKeys}
            onFollow={(href) => {
              setNotice(null); // its own link ends it, even to the page already shown
              jump(href);
            }}
          />
        ) : (
          search?.verified === "1" && <Notice className="lib-notice">Email confirmed.</Notice>
        )}
        <div className="lib-head">
          <h1 className="lib-h1">Library</h1>
          {/* Never the last view's count beside a page that couldn't be read. */}
          {resolved && !failed && <p className="lib-count">{headText(resolved.view.total, resolved.query.sort)}</p>}
        </div>
        <p role="status" className="sr-only">{announcement}</p>
        {/* Held (in place, unseen) until the first page is in, so the list doesn't move when it shows. */}
        {!emptyLibrary && (
          <LibraryControls query={controlsQuery} onChange={(next) => change(next)} held={!resolved && !failed} />
        )}
        {/* Filters and sort crossfade the list (AC11g); other updates (a page, a refresh) don't animate. */}
        <ViewTransition update={{ [CROSSFADE]: "lib-crossfade", default: "none" }} default="none">
          <Suspense fallback={<LibrarySkeleton />}>
            {library ? (
              <ListBoundary library={library} onRetry={retry}>
                <EntryList
                  library={library}
                  query={query}
                  urlKeys={urlKeys}
                  present={present}
                  listStart={markListStart}
                  onOpen={openCard}
                  onAdd={() => addInput.current?.focus()}
                  onClear={() => change(unfiltered(query), true)}
                  onJump={jump}
                />
              </ListBoundary>
            ) : (
              <LibrarySkeleton />
            )}
          </Suspense>
        </ViewTransition>
      </main>

      <SiteFooter signedIn inert={panelOpen} />

      <EntryPanel
        search={search}
        open={panelOpen}
        away={away && current === null}
        content={shown}
        instant={instant}
        returnFocus={() => (opener.current?.isConnected ? opener.current : addInput.current)}
        onClose={close}
        onClosed={() => setAway(false)}
        onSaved={saved}
        onDeleted={deleted}
      />
    </SitePage>
  );
}

/** "Added <title> · page N", linking to that page of this view; when the filters hide the title, its page among all
 *  titles under the same sort. */
function AddedNotice({ notice: { name, placement }, query, urlKeys, onFollow }: {
  notice: AddNotice;
  query: LibraryQuery;
  urlKeys: URLSearchParams;
  onFollow: (href: string) => void;
}) {
  if (!placement) return <Notice className="lib-notice">Added {name}</Notice>;
  const href = serializeLibraryQuery({ ...(placement.hidden ? unfiltered(query) : query), page: placement.page }, urlKeys);
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (!plainClick(event)) return;
    event.preventDefault();
    onFollow(href);
  }
  return (
    <Notice className="lib-notice">
      Added {name} · <a className="site-link" href={href} onClick={follow}>page {placement.page}</a>
      {placement.hidden && " of all titles"}
    </Notice>
  );
}
