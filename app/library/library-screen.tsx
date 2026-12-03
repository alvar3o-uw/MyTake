"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Entry } from "@/lib/dal";
import { AddSearch, type Lookup } from "./add-search";
import { EntryList, LibrarySkeleton } from "./entry-list";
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

/** The signed-in library: top bar with the Add field, the A–Z list, and the entry panel. `entries` is null while
 *  the session check runs (the static shell), then a promise that resolves once TMDB titles are in. */
export function LibraryScreen({ entries }: { entries: Promise<LibraryItem[]> | null }) {
  const list = useResolved(entries);
  const [added, setAdded] = useState<LibraryItem[]>([]); // saved here, before the refreshed list arrives
  const [adding, setAdding] = useState<SearchResult | null>(null);
  const entryId = useSyncExternalStore(subscribeUrl, entryInUrl, () => null);
  const addInput = useRef<HTMLInputElement>(null);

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

  function pick(result: SearchResult) {
    const { logged, entry } = lookup(result);
    if (entry) return setEntryInUrl(entry.id);
    if (logged && result.entryId) return setEntryInUrl(result.entryId); // opens once the list is in
    setAdding(result);
  }

  function close() {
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
    setAdded((items) => items.filter((item) => item.id !== id));
    close();
  }

  const count = list?.length;

  return (
    <>
      <header className="lib-top">
        <div className="lib-top-inner">
          <Link className="lib-brand" href="/library" aria-label="MyTake, library">
            <span>My<span className="lib-brand-take">Take.</span></span>
          </Link>
          <AddSearch inputRef={addInput} lookup={lookup} onPick={pick} shell={entries === null} />
          <SignOutButton className="lib-signout" />
        </div>
      </header>

      <main className="lib-main">
        <div className="lib-head">
          <h1 className="lib-h1">Library</h1>
          {count !== undefined && <p className="lib-count">{count} {count === 1 ? "title" : "titles"} · A–Z</p>}
        </div>
        <Suspense fallback={<LibrarySkeleton />}>
          {entries ? (
            <EntryList
              entries={entries}
              onOpen={(item) => setEntryInUrl(item.id)}
              onAdd={() => addInput.current?.focus()}
            />
          ) : (
            <LibrarySkeleton />
          )}
        </Suspense>
      </main>

      <EntryPanel open={current !== null} content={shown} onClose={close} onSaved={saved} onDeleted={deleted} />
    </>
  );
}
