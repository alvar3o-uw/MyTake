import type { Metadata } from "next";
import { notFound, unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getShow, getShowTitle, verifySession } from "@/lib/dal";
import { ShowFrame } from "./frame";
import { ShowLoading } from "./show-loading";
import { ShowScreen } from "./show-screen";
import type { ShowView } from "./types";

// Proxy gates the HTTP response. The DAL checks ownership again for the page read.
export const instant = false;

type ShowParams = PageProps<"/shows/[id]">["params"];

export async function generateMetadata({ params }: { params: ShowParams }): Promise<Metadata> {
  const { id } = await params;
  try {
    const name = await getShowTitle(id);
    return { title: name ? `${name} · MyTake` : "Show · MyTake" };
  } catch (error) {
    unstable_rethrow(error);
    return { title: "Show · MyTake" };
  }
}

async function SignedInShow({ params }: { params: ShowParams }) {
  await connection();
  await verifySession();
  const { id } = await params;
  const show = await getShow(id);
  if (!show) notFound();

  // Only what the screen shows of the entry goes to the browser.
  const { id: entryId, mediaType, tmdbId, status, rating, take, title, progressRevision, headerRevision, updatedAt } = show.header;
  const view: ShowView = { ...show, header: { id: entryId, mediaType, tmdbId, status, rating, take, title, progressRevision, headerRevision, updatedAt } };
  // Next reuses the page's slot for the next show, so each show needs its own screen state.
  return <ShowScreen key={entryId} show={view} />;
}

// The page's loading state (what the library's panel knew, and season skeleton rows) streams first, inside the same frame.
export default function ShowPage({ params }: PageProps<"/shows/[id]">) {
  return (
    <Suspense fallback={<ShowFrame><ShowLoading /></ShowFrame>}>
      <SignedInShow params={params} />
    </Suspense>
  );
}
