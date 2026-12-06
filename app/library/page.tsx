import type { Metadata } from "next";
import { Suspense } from "react";
import { listEntries, verifySession } from "@/lib/dal";
import { LibraryScreen, type LibrarySearch } from "./library-screen";
import type { LibraryItem } from "./types";

export const metadata: Metadata = {
  title: "Library · MyTake",
};

// Signed-in only: the session check redirects to /sign-in. The list streams in after the top bar, so search and
// add work while TMDB titles load (round 1, O6).
async function SignedInLibrary({ searchParams }: { searchParams: LibrarySearch }) {
  await verifySession();
  const entries = listEntries().then((rows) => rows.map(
    ({ id, mediaType, tmdbId, status, rating, take, title }): LibraryItem => ({
      id, mediaType, tmdbId, status, rating, take, title,
    }),
  ));
  return <LibraryScreen entries={entries} searchParams={searchParams} />;
}

export default function LibraryPage({ searchParams }: { searchParams: LibrarySearch }) {
  return (
    <Suspense fallback={<LibraryScreen entries={null} searchParams={searchParams} />}>
      <SignedInLibrary searchParams={searchParams} />
    </Suspense>
  );
}
