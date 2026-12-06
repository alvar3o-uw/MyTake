"use client";

import { useRouter } from "next/navigation";
import { Suspense, use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Notice, SiteFooter, SitePage } from "@/app/_site/chrome";
import type { Entry } from "@/lib/dal";
import { AddSearch, type Lookup } from "./add-search";
import { EntryList, LibrarySkeleton, type OpenEntry } from "./entry-list";
import { contentKey, EntryPanel, type PanelContent } from "./entry-panel";
import { SignedInTop } from "./signed-in-top";
import type { LibraryItem, SearchResult } from "./types";
import "./library.css";

// The open entry lives in the URL (?entry=<id>), so a reload or a new tab opens it again.
const urlListeners = new Set<() => void>();

function subscribeUrl(onChange: () => void) {
  urlListeners.add(onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    urlListeners.delete(onChange);
    window.removeEventListener("popstate", onChange);
  };
}

function entryInUrl() {
  return new URLSearchParams(window.location.search).get("entry");
}

function setEntryInUrl(id: string | null) {
  window.history.replaceState(null, "", id ? `/library?entry=${encodeURIComponent(id)}` : "/library");
  for (const onChange of urlListeners) onChange();
}

/** The list once it's in, kept while a refreshed list loads; null until then. */
function useResolved(entries: Promise<LibraryItem[]> | null) {
  const [resolved, setResolved] = useState<LibraryItem[] | null>(null);
  useEffect(() => {
    let live = true;
    entries?.then((list) => {
      if (live) setResolved(list);
    });
    return () => {
      live = false;
    };
  }, [entries]);
  return resolved;
}

const sameTitle = (a: { mediaType: string; tmdbId: number }, mediaType: string, tmdbId: number) =>
  a.mediaType === mediaType && a.tmdbId === tmdbId;

/** The list's row holds what was saved here. */
const caughtUp = (row: LibraryItem, saved: LibraryItem) =>
  row.id === saved.id && row.status === saved.status && row.rating === saved.rating && row.take === saved.take;

/** The item or title a panel shows. */
const source = (content: PanelContent | null) => content && (content.kind === "edit" ? content.item : content.title);

/** The library's search params, read where they're shown (inside Suspense). */
export type LibrarySearch = Promise<{ verified?: string | string[] }>;

/** After a confirm link signs in (/library?verified=1, F3b AC5): under the top bar, above the page head. */
function VerifiedNotice({ searchParams }: { searchParams: LibrarySearch }) {
  const { verified } = use(searchParams);
  return verified === "1" ? <Notice className="lib-notice">Email confirmed.</Notice> : null;
}

// After the panel closes, a card may sit where Save, Add or Close was: ignore pointer clicks on cards this long, so
// a double click can't open it (craft.md's Ban on controls left under the pointer).
const CARD_GUARD_MS = 400;

/** The signed-in library: top bar with the Add field, the A–Z list, and the entry panel. `entries` is null while
 *  the session check runs (the static shell), then a promise that resolves once TMDB titles are in. */
export function LibraryScreen({ entries, searchParams }: {
  entries: Promise<LibraryItem[]> | null;
  searchParams?: LibrarySearch;
}) {
  const router = useRouter();
  const list = useResolved(entries);
  const [added, setAdded] = useState<LibraryItem[]>([]); // saved here, before the refreshed list has them
  const [removed, setRemoved] = useState<string[]>([]); // deleted here: wins over a list or a reply from before
  const [adding, setAdding] = useState<SearchResult | null>(null);
  const entryId = useSyncExternalStore(subscribeUrl, entryInUrl, () => null);
  const addInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null); // where focus returns when the panel closes
  const openKey = useRef<string | null>(null); // what the open panel shows, for saves and deletes that end later
  const cardsIgnoredUntil = useRef(0);
  const [instant, setInstant] = useState(true); // a panel opened by the URL or the keyboard appears without motion

  // What was saved here wins until a refreshed list has it; from then on the list wins.
  const [listSeen, setListSeen] = useState(list);
  if (list !== listSeen) {
    setListSeen(list);
    setAdded((items) => items.filter((item) => !list?.some((row) => caughtUp(row, item))));
  }
  const known = (match: (item: LibraryItem) => boolean) => added.find(match) ?? list?.find(match);

  const editing = entryId ? known((item) => item.id === entryId) : undefined;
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

  const lookup: Lookup = (result) => {
    const entry = known((item) => sameTitle(item, result.mediaType, result.id) && !removed.includes(item.id)) ?? null;
    // The search also knows entries this tab hasn't seen (added in another tab), unless this tab deleted it since.
    const loggedElsewhere = result.logged && !(result.entryId && removed.includes(result.entryId));
    return { logged: entry !== null || loggedElsewhere, entry };
  };

  function pick(result: SearchResult, byKeyboard: boolean) {
    opener.current = addInput.current;
    setInstant(byKeyboard);
    const { logged, entry } = lookup(result);
    if (entry) return setEntryInUrl(entry.id);
    if (logged && result.entryId) {
      if (list) router.refresh(); // the list here doesn't have it yet: fetch one that does
      return setEntryInUrl(result.entryId); // opens once the list has it
    }
    setAdding(result);
  }

  const openCard: OpenEntry = (item, byKeyboard, card) => {
    if (!byKeyboard && Date.now() < cardsIgnoredUntil.current) return;
    opener.current = card;
    setInstant(byKeyboard);
    setEntryInUrl(item.id);
  };

  function close() {
    cardsIgnoredUntil.current = Date.now() + CARD_GUARD_MS;
    setAdding(null);
    if (entryInUrl()) setEntryInUrl(null);
  }

  // A save or delete that ends after its panel moved on (closed, or showing another entry) leaves that panel be.
  function saved(entry: Entry, content: PanelContent) {
    const { id, mediaType, tmdbId, status, rating, take } = entry;
    const title = content.kind === "add" ? content.title : content.item.title;
    const item: LibraryItem = { id, mediaType, tmdbId, status, rating, take, title };
    setAdded((items) => [...items.filter((other) => other.id !== id), item]);
    if (openKey.current === contentKey(content)) close();
  }

  function deleted(id: string) {
    setAdded((items) => items.filter((item) => item.id !== id));
    setRemoved((ids) => [...ids, id]);
    if (openKey.current !== id) return;
    opener.current = addInput.current; // its card is going away
    close();
  }

  const count = list?.length;
  const panelOpen = current !== null;

  return (
    <SitePage>
      <SignedInTop here="/library" inert={panelOpen}>
        <AddSearch inputRef={addInput} lookup={lookup} onPick={pick} shell={entries === null} />
      </SignedInTop>

      <main className="lib-main" inert={panelOpen}>
        {searchParams && (
          <Suspense fallback={null}>
            <VerifiedNotice searchParams={searchParams} />
          </Suspense>
        )}
        <div className="lib-head">
          <h1 className="lib-h1">Library</h1>
          {count !== undefined && <p className="lib-count">{count} {count === 1 ? "title" : "titles"} · A–Z</p>}
        </div>
        <Suspense fallback={<LibrarySkeleton />}>
          {entries ? (
            <EntryList
              entries={entries}
              onOpen={openCard}
              onAdd={() => addInput.current?.focus()}
            />
          ) : (
            <LibrarySkeleton />
          )}
        </Suspense>
      </main>

      <SiteFooter signedIn inert={panelOpen} />

      <EntryPanel
        open={panelOpen}
        content={shown}
        instant={instant}
        returnFocus={() => (opener.current?.isConnected ? opener.current : addInput.current)}
        onClose={close}
        onSaved={saved}
        onDeleted={deleted}
      />
    </SitePage>
  );
}
