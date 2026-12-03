"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SiteFooter, SitePage } from "@/app/_site/chrome";
import type { Entry } from "@/lib/dal";
import { AddSearch, type Lookup } from "./add-search";
import { EntryList, LibrarySkeleton, type OpenEntry } from "./entry-list";
import { contentKey, EntryPanel, type PanelContent } from "./entry-panel";
import { SignOutButton } from "./sign-out-button";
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

// After the panel closes, a card may sit where Save, Add or Close was: ignore pointer clicks on cards this long, so
// a double click can't open it (craft.md's Ban on controls left under the pointer).
const CARD_GUARD_MS = 400;

/** The signed-in library: top bar with the Add field, the A–Z list, and the entry panel. `entries` is null while
 *  the session check runs (the static shell), then a promise that resolves once TMDB titles are in. */
export function LibraryScreen({ entries }: { entries: Promise<LibraryItem[]> | null }) {
  const list = useResolved(entries);
  const [added, setAdded] = useState<LibraryItem[]>([]); // saved here, before the refreshed list arrives
  const [adding, setAdding] = useState<SearchResult | null>(null);
  const entryId = useSyncExternalStore(subscribeUrl, entryInUrl, () => null);
  const addInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null); // where focus returns when the panel closes
  const cardsIgnoredUntil = useRef(0);
  const [instant, setInstant] = useState(true); // a panel opened by the URL or the keyboard appears without motion

  const findById = (id: string) => list?.find((item) => item.id === id) ?? added.find((item) => item.id === id);
  const editing = entryId ? findById(entryId) : undefined;
  const current: PanelContent | null = editing
    ? { kind: "edit", item: editing }
    : adding ? { kind: "add", title: adding } : null;

  // Keep the last content on screen while the panel plays its exit.
  const [shown, setShown] = useState<PanelContent | null>(current);
  if (current && (!shown || contentKey(current) !== contentKey(shown))) setShown(current);

  const lookup: Lookup = (result) => {
    const entry = list?.find((item) => sameTitle(item, result.mediaType, result.id))
      ?? added.find((item) => sameTitle(item, result.mediaType, result.id)) ?? null;
    return { logged: list ? entry !== null : result.logged || entry !== null, entry };
  };

  function pick(result: SearchResult, byKeyboard: boolean) {
    opener.current = addInput.current;
    setInstant(byKeyboard);
    const { logged, entry } = lookup(result);
    if (entry) return setEntryInUrl(entry.id);
    if (logged && result.entryId) return setEntryInUrl(result.entryId); // opens once the list is in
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

  function saved(entry: Entry, content: PanelContent) {
    const { id, mediaType, tmdbId, status, rating, take } = entry;
    const title = content.kind === "add" ? content.title : content.item.title;
    const item: LibraryItem = { id, mediaType, tmdbId, status, rating, take, title };
    setAdded((items) => [...items.filter((other) => other.id !== id), item]);
    close();
  }

  function deleted(id: string) {
    opener.current = addInput.current; // its card is going away
    setAdded((items) => items.filter((item) => item.id !== id));
    close();
  }

  const count = list?.length;
  const panelOpen = current !== null;

  return (
    <SitePage>
      <header className="lib-top" inert={panelOpen}>
        <div className="lib-top-inner">
          <Link className="lib-brand" href="/library" aria-label="MyTake, library">
            <span>My<span className="lib-brand-take">Take.</span></span>
          </Link>
          <AddSearch inputRef={addInput} lookup={lookup} onPick={pick} shell={entries === null} />
          <SignOutButton className="lib-signout" />
        </div>
      </header>

      <main className="lib-main" inert={panelOpen}>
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
