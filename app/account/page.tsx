import type { Metadata } from "next";
import { getAccount, getAccountStats, getDemoStatus, getEpisodeNames, verifySession, type AccountStats } from "@/lib/dal";
import { AccountScreen } from "./account-screen";

export const metadata: Metadata = {
  title: "Account · MyTake",
};

/** Every view's top episodes, once each, for one names lookup. */
function topEpisodes({ views }: AccountStats) {
  const all = new Map<string, AccountStats["views"]["all"]["topEpisodes"][number]>();
  for (const view of Object.values(views)) {
    for (const episode of view.topEpisodes) all.set(`${episode.entryId}:${episode.tmdbEpisodeId}`, episode);
  }
  return [...all.values()];
}

// Signed-in only: proxy.ts sends visitors without a session cookie to /sign-in, and the session check redirects
// there too. The page renders at once; the email, the stats and the episode names each stream in inside the screen's
// Suspense boundaries. Names never hold up the stats: getEpisodeNames gives up after 2.5 s, with nulls.
export default function AccountPage() {
  const stats = verifySession().then(() => getAccountStats());
  const names = stats.then(async (read) => (await getEpisodeNames(topEpisodes(read)))
    .map(({ entryId, tmdbEpisodeId, name, stillUrl }) => ({ entryId, tmdbEpisodeId, name, stillUrl })))
    // A failed lookup means rows without names, never a stats error (a failed stats read fails this too, unseen).
    .catch(() => []);
  // The demo's status is the layout's read (cached per request): a demo's forms are off and its email reads
  // "Demo account" (AC13).
  return (
    <AccountScreen email={getAccount().then(({ email }) => email)} demo={getDemoStatus()} stats={stats} names={names} />
  );
}
