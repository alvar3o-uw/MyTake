import type { Metadata } from "next";
import { connection } from "next/server";
import { Landing, MOTION_SCRIPT } from "@/app/_landing/landing";
import { demoSwitch } from "@/app/_site/demo-switch";
import { listSampleEntries } from "@/lib/dal";

const title = "MyTake · Films, TV and anime, with your take";
const description = "One place to log films, TV and anime, each with a 0.0–10.0 rating and a short take of your own.";

// What a shared link shows (demo-account AC15): this title and line, and app/opengraph-image.tsx's card (1200x630,
// drawn at build, so no fetch when it's requested), which Next adds with its size, type and alt. On Vercel the image's
// absolute URL comes from the production domain (Next's fallback for a missing metadataBase).
export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description, siteName: "MyTake", type: "website" },
  twitter: { card: "summary_large_image", title, description },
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
      <Landing sample={loadSample()} demo={demoSwitch(searchParams)} searchParams={searchParams} />
    </>
  );
}
