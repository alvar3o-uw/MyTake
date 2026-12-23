"use client";

import { Autocomplete } from "@base-ui/react/autocomplete";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useDemoEnded } from "@/app/_site/demo";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ResultContent } from "./badges";
import { useDelayedFlag, useWide } from "./hooks";
import type { LibraryItem, SearchResult } from "./types";

const PAUSE_MS = 300; // ask once typing pauses (Q39)
const DOWN = "Search is down, try again";
const LIMITED = "Too many searches, try again later";

/** `problem`: why there are no results to show, when the search itself failed. */
type Reply = { query: string; results: SearchResult[]; problem: string | null };
export type Lookup = (result: SearchResult) => { logged: boolean; entry: LibraryItem | null };

function letters(text: string) {
  return Array.from(text.trim()).length;
}

/** The Add field: a live dropdown of TMDB matches (2+ letters, ~300 ms pause, only the latest reply shown). */
export function AddSearch({ inputRef, lookup, onPick, shell = false, cleared = 0 }: {
  inputRef: RefObject<HTMLInputElement | null>;
  lookup: Lookup;
  /** `byKeyboard`: picked with Enter, so the panel opens without motion. */
  onPick: (result: SearchResult, byKeyboard: boolean) => void;
  /** The static shell's copy, shown while the session check runs: no id, so the live field's id stays unique. */
  shell?: boolean;
  /** Adds saved so far: each new one clears the field, so focus comes back to it with its results closed. */
  cleared?: number;
}) {
  const [text, setText] = useState("");
  const [reply, setReply] = useState<Reply | null>(null);
  const [pending, setPending] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const ended = useDemoEnded();
  const latest = useRef(0);
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const searching = useDelayedFlag(pending && !ended);
  const wide = useWide();

  // The list renders inline (Base UI's popup layer would hide the rest of the page from assistive tech while it's
  // open), so closing on a press outside is done here.
  useEffect(() => {
    function onPress(event: PointerEvent) {
      if (!box.current?.contains(event.target as Node)) setDismissed(true);
    }
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, []);

  // "/" focuses the Add field from anywhere on the page, except while the panel holds the page inert.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (inputRef.current?.closest("[inert]")) return;
      event.preventDefault();
      inputRef.current?.focus();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inputRef]);

  useEffect(() => () => clearTimeout(pause.current), []);

  const [clearedSeen, setClearedSeen] = useState(cleared);
  if (cleared !== clearedSeen) {
    setClearedSeen(cleared);
    setText("");
    setReply(null);
    setPending(false);
  }
  // A search still waiting for its pause or its reply no longer belongs to the cleared field or ended demo.
  useEffect(() => {
    clearTimeout(pause.current);
    latest.current++;
  }, [cleared, ended]);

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
        if (response.status === 429) return settle({ query, results: [], problem: LIMITED });
        if (!response.ok) throw new Error(`Search answered ${response.status}`);
        const { results } = (await response.json()) as { results: SearchResult[] };
        settle({ query, results, problem: null });
      })
      .catch(() => settle({ query, results: [], problem: DOWN }));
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

  // Try again asks for the text in the field now, which may be newer than the text that failed.
  function retry() {
    clearTimeout(pause.current);
    search(text.trim());
  }

  const open = !ended && !dismissed && letters(text) >= 2 && reply !== null;
  const hasResults = Boolean(reply?.results.length);
  // Results belong to the text that asked for them: older ones stay in view (no flicker) but can't be picked.
  const fresh = reply?.query === text.trim();
  const message = reply?.problem
    ?? (reply && reply.results.length === 0 ? `No titles match “${reply.query}”` : null);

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
      disabled={shell || ended}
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
            placeholder={wide ? "Search films, shows and anime" : "Films, shows and anime"}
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
                {reply?.problem && <Button variant="outline" size="sm" onClick={retry}>Try Again</Button>}
              </div>
            )}
            {hasResults && <Autocomplete.List className="lib-results" aria-label="Matching titles" aria-busy={!fresh || undefined}>
              {(result: SearchResult) => {
                const { logged, entry } = lookup(result);
                return (
                  <Autocomplete.Item
                    key={`${result.mediaType}-${result.id}`}
                    value={result}
                    className="lib-result"
                    disabled={!fresh}
                    onClick={(event) => {
                      if (fresh) onPick(result, event.detail === 0);
                    }}
                  >
                    <ResultContent title={result} logged={logged} status={entry?.status ?? null} />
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
