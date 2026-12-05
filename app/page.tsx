import type { Metadata } from "next";
import { connection } from "next/server";
import { Landing, MOTION_SCRIPT } from "@/app/_landing/landing";
import { listSampleEntries } from "@/lib/dal";

export const metadata: Metadata = {
  title: "MyTake · Films, TV and anime, with your take",
  description: "One place to log films, TV and anime, each with a 0.0–10.0 rating and a short take of your own.",
};

// The sample is read per request, never at build time (the build has no TMDB key, AC12); its titles come from the
// TMDB cache after the first visit. Signed-in visitors never get here: proxy.ts sends them to /library.
async function loadSample() {
  await connection();
  return listSampleEntries();
}

export default function Home({ searchParams }: { searchParams: Promise<{ account?: string | string[] }> }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: MOTION_SCRIPT }} />
      <Landing sample={loadSample()} searchParams={searchParams} />
    </>
  );
}
