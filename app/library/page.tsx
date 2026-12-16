import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { getEntry, listLibrary, verifySession, type LibraryEntry, type LibraryListItem } from "@/lib/dal";
import { parseLibraryQuery, type LibrarySearchParams } from "@/lib/library-query";
import { LibraryScreen } from "./library-screen";
import type { LibraryItem } from "./types";

export const metadata: Metadata = {
  title: "Library · MyTake",
};

type LibrarySearch = Promise<LibrarySearchParams>;

function toItem(entry: LibraryEntry | LibraryListItem): LibraryItem {
  const { id, mediaType, tmdbId, status, rating, take, title } = entry;
  const progress = "progress" in entry ? entry.progress : null;
  const progressLabel = "progressLabel" in entry ? entry.progressLabel : null;
  const showExtras = "showExtras" in entry ? entry.showExtras : undefined;
  return { id, mediaType, tmdbId, status, rating, take, title, progress, progressLabel, showExtras };
}

// The list streams after the top bar so search and add work while missing titles load.
async function SignedInLibrary({ searchParams }: { searchParams: LibrarySearch }) {
  // A runtime prefetch must not fill missing titles or schedule a refresh.
  await connection();
  await verifySession();
  const search = await searchParams;
  const library = listLibrary(parseLibraryQuery(search)).then(async (view) => {
    const { entry } = search;
    const linked = typeof entry === "string" && !view.items.some((item) => item.id === entry)
      ? await getEntry(entry)
      : null;
    return { ...view, items: view.items.map(toItem), linkedEntry: linked && toItem(linked) };
  });
  return <LibraryScreen library={library} search={search} />;
}

export default function LibraryPage({ searchParams }: { searchParams: LibrarySearch }) {
  return (
    <Suspense fallback={<LibraryScreen library={null} />}>
      <SignedInLibrary searchParams={searchParams} />
    </Suspense>
  );
}
