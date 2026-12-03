"use client";

import { Autocomplete } from "@base-ui/react/autocomplete";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Poster, StatusChip, titleMeta } from "./badges";
import type { LibraryItem, SearchResult } from "./types";

const PAUSE_MS = 300; // ask once typing pauses (Q39)
const SPINNER_DELAY_MS = 200; // a spinner waits 150–300 ms before showing...
const SPINNER_MIN_MS = 300; // ...and once shown stays at least 300 ms

type Reply = { query: string; results: SearchResult[]; down: boolean };
export type Lookup = (result: SearchResult) => { logged: boolean; entry: LibraryItem | null };

/** True once `on` has held for `delay` ms; once true, stays true for at least `min` ms. */
function useDelayedFlag(on: boolean, delay: number, min: number) {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (on === shown) return;
    const wait = on ? delay : Math.max(0, min - (Date.now() - shownAt.current));
    const timer = setTimeout(() => {
      if (on) shownAt.current = Date.now();
      setShown(on);
    }, wait);
    return () => clearTimeout(timer);
  }, [on, shown, delay, min]);
  return shown;
}

function letters(text: string) {
  return Array.from(text.trim()).length;
}

/** The Add field: a live dropdown of TMDB matches (2+ letters, ~300 ms pause, only the latest reply shown). */
export function AddSearch({ inputRef, lookup, onPick, shell = false }: {
  inputRef: RefObject<HTMLInputElement | null>;
  lookup: Lookup;
  onPick: (result: SearchResult) => void;
  /** The static shell's copy, shown while the session check runs: no id, so the live field's id stays unique. */
  shell?: boolean;
}) {
  const [text, setText] = useState("");
  const [reply, setReply] = useState<Reply | null>(null);
  const [pending, setPending] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const latest = useRef(0);
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const searching = useDelayedFlag(pending, SPINNER_DELAY_MS, SPINNER_MIN_MS);

  // The list renders inline (Base UI's popup layer would hide the rest of the page from assistive tech while it's
  // open), so closing on a press outside is done here.
  useEffect(() => {
    function onPress(event: PointerEvent) {
      if (!box.current?.contains(event.target as Node)) setDismissed(true);
    }
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, []);

  // "/" focuses the Add field from anywhere on the page.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      inputRef.current?.focus();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inputRef]);

  useEffect(() => () => clearTimeout(pause.current), []);

  function search(query: string) {
    const id = ++latest.current;
    setPending(true);
    const settle = (next: Reply) => {
      if (id !== latest.current) return; // a newer text has asked since: drop this reply
      setReply(next);
      setPending(false);
    };
    fetch(`/api/search?q=${encodeURIComponent(query)}`, { headers: { Accept: "application/json" } })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Search answered ${response.status}`);
        const { results } = (await response.json()) as { results: SearchResult[] };
        settle({ query, results, down: false });
      })
      .catch(() => settle({ query, results: [], down: true }));
  }

  function change(value: string) {
    setText(value);
    setDismissed(false);
    clearTimeout(pause.current);
    if (letters(value) < 2) {
      latest.current++;
      setPending(false);
      setReply(null);
      return;
    }
    pause.current = setTimeout(() => search(value.trim()), PAUSE_MS);
  }

  const open = !dismissed && letters(text) >= 2 && reply !== null;
  const hasResults = Boolean(reply?.results.length);
  const message = reply?.down
    ? "Search is down, try again"
    : reply && reply.results.length === 0 ? `No titles match “${reply.query}”` : null;

  return (
    <Autocomplete.Root
      inline
      items={reply?.results ?? []}
      filter={null}
      value={text}
      onValueChange={(value, details) => {
        if (details.reason !== "item-press") change(value);
      }}
      open={open}
      onOpenChange={(next) => setDismissed(!next)}
      itemToStringValue={(result: SearchResult) => result.name}
      disabled={shell}
    >
      <div
        ref={box}
        className="lib-search"
        onBlur={(event) => {
          if (event.relatedTarget && !box.current?.contains(event.relatedTarget)) setDismissed(true);
        }}
      >
        <Autocomplete.InputGroup className="lib-add">
          <label className="lib-add-label" htmlFor={shell ? undefined : "add-q"}>
            <span className="lib-plus" aria-hidden="true"><Plus size={14} strokeWidth={2.75} /></span>
            Add
          </label>
          <Autocomplete.Input
            id={shell ? undefined : "add-q"}
            ref={inputRef}
            type="search"
            className="lib-add-input"
            placeholder="Search films, shows and anime"
            aria-label="Add a title: search films, shows and anime"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            aria-expanded={open && hasResults}
            onFocus={() => setDismissed(false)}
            onClick={() => setDismissed(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && open) setDismissed(true);
            }}
          />
          <span className="lib-add-end">
            {searching
              ? <Spinner aria-label="Searching" />
              : <kbd className="lib-hint" aria-hidden="true">/</kbd>}
          </span>
        </Autocomplete.InputGroup>

        {open && (
          <div className="lib-popup">
            {message && (
              <div className="lib-status">
                <Autocomplete.Status>{message}</Autocomplete.Status>
                {reply?.down && (
                  <Button variant="outline" size="sm" onClick={() => search(reply.query)}>Try again</Button>
                )}
              </div>
            )}
            {hasResults && <Autocomplete.List className="lib-results" aria-label="Matching titles">
              {(result: SearchResult) => {
                const { logged, entry } = lookup(result);
                return (
                  <Autocomplete.Item
                    key={`${result.mediaType}-${result.id}`}
                    value={result}
                    className="lib-result"
                    onClick={() => onPick(result)}
                  >
                    <Poster url={result.posterUrl} className="lib-result-poster" />
                    <span className="lib-result-text">
                      <span className="lib-result-name">{result.name}</span>
                      <span className="lib-result-meta">{titleMeta(result)}</span>
                    </span>
                    {logged && (
                      <span className="lib-result-logged">
                        <span>In library</span>
                        {entry && <StatusChip status={entry.status} />}
                      </span>
                    )}
                  </Autocomplete.Item>
                );
              }}
            </Autocomplete.List>}
          </div>
        )}
      </div>
    </Autocomplete.Root>
  );
}
