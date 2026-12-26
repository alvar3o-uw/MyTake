"use client";

import { catchError, type ErrorInfo } from "next/error";
import Link from "next/link";
import { Suspense, use, useEffect, useRef, useState, useTransition } from "react";
import { useDelayedFlag } from "@/app/library/hooks";
import { Glide } from "@/components/glide";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusChip } from "@/app/library/badges";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AccountStats } from "@/lib/dal";
import { band, formatRating } from "@/lib/rating-input";

type ViewKey = keyof AccountStats["views"];
type View = AccountStats["views"][ViewKey];
type Episode = View["topEpisodes"][number];
export type EpisodeName = { entryId: string; tmdbEpisodeId: number; name: string | null; stillUrl: string | null };

const media = [["film", "Film"], ["tv", "TV"], ["anime", "Anime"]] as const;
const views = [["all", "All"], ...media] as const;
const episodeKey = ({ entryId, tmdbEpisodeId }: Pick<Episode, "entryId" | "tmdbEpisodeId">) => `${entryId}:${tmdbEpisodeId}`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const code = ({ seasonNumber, episodeNumber }: Episode) => `S${seasonNumber}E${episodeNumber}`;
const CHART_HEIGHT = 120; // px for the tallest bar

/** A rating in its band (the F6 bands), as the show page's row figure. */
function Figure({ rating }: { rating: number | null }) {
  if (rating === null) {
    return (
      <span className="acct-fig">
        <span aria-hidden="true">–</span>
        <span className="sr-only">No average</span>
      </span>
    );
  }
  return <span className="acct-fig" data-band={band(rating)}>{formatRating(rating)}</span>;
}

/** The stats while they're read: shapes like the status counts and the table. */
export function StatsSkeleton() {
  return (
    <div className="acct-card" aria-busy="true">
      <div className="acct-skeleton-counts">
        {[0, 1, 2].map((index) => <Skeleton key={index} className="acct-skeleton-count" />)}
      </div>
      {[0, 1, 2, 3].map((index) => <Skeleton key={index} className="acct-skeleton-row" />)}
      <span className="sr-only">Loading your stats</span>
    </div>
  );
}

/** The stats couldn't be read: one line and Try Again, which reads the page again (busy, its label kept, until the
 *  stats are in or fail again). The rest of the page stays usable. */
function StatsFailed(_props: object, { retry }: ErrorInfo) {
  const [retrying, startRetry] = useTransition();
  const showSpinner = useDelayedFlag(retrying);
  return (
    <div className="acct-card acct-failed">
      <p role="alert" className="acct-failed-line">Couldn&apos;t load your stats. Check your connection and try again.</p>
      <Button variant="outline" onClick={() => startRetry(retry)} disabled={retrying} aria-busy={retrying || undefined}>
        {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
        Try Again
      </Button>
    </div>
  );
}

/** Around the stats: a failed read shows StatsFailed in their place (Next's own redirects pass through). */
export const StatsBoundary = catchError(StatsFailed);

/** The Stats section's body (F7 AC9–AC14): counts by status, the medium and episode rows, then under the
 *  All/Film/TV/Anime switch the chart and the top 5s. Episode names arrive on their own (`names`): until then, or
 *  if TMDB never answers, the rows show without them. */
export function AccountStatsView({ stats, names }: { stats: Promise<AccountStats>; names: Promise<EpisodeName[]> }) {
  const { statusCounts, episodeRatings, views: byView } = use(stats);
  const [picked, setPicked] = useState<ViewKey>("all");

  if (!statusCounts.watchlist && !statusCounts.watching && !statusCounts.watched) {
    return <p className="acct-line"><Link className="site-link" href="/library">Add a title</Link> to see your stats.</p>;
  }

  // A title's medium, for the All view's lists: a title in the overall top 5 is in its medium's top 5 too.
  const mediumOf = new Map<string, string>();
  for (const [key, label] of media) for (const { entryId } of byView[key].topTitles) mediumOf.set(entryId, label);

  return (
    <>
      <div className="acct-card">
        <ul className="acct-status" aria-label="Titles by status">
          {(["watchlist", "watching", "watched"] as const).map((status) => (
            <li key={status}><span className="acct-count">{statusCounts[status]}</span><StatusChip status={status} /></li>
          ))}
        </ul>
        <table className="acct-table">
          <caption className="sr-only">Titles and average rating by medium, and episode ratings</caption>
          <thead>
            <tr><th scope="col">Medium</th><th scope="col">Titles</th><th scope="col" className="acct-avg">Average</th></tr>
          </thead>
          <tbody>
            {media.map(([key, label]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{plural(byView[key].count, "title", "titles")}</td>
                <td className="acct-avg"><Figure rating={byView[key].averageRating} /></td>
              </tr>
            ))}
            <tr className="acct-episodes">
              <th scope="row">Episodes</th>
              <td>{episodeRatings.count ? `${episodeRatings.count} rated` : "None rated"}</td>
              <td className="acct-avg"><Figure rating={episodeRatings.averageRating} /></td>
            </tr>
          </tbody>
        </table>
      </div>

      <Tabs value={picked} onValueChange={(value) => setPicked(value as ViewKey)} className="acct-views">
        <TabsList className="acct-switch" aria-label="Ratings for" activateOnFocus>
          {views.map(([key, label]) => <TabsTrigger key={key} value={key} className="acct-seg">{label}</TabsTrigger>)}
          <Glide pick={picked} />
        </TabsList>
        {views.map(([key]) => (
          <TabsContent key={key} value={key} className="acct-view">
            <Chart histogram={byView[key].histogram} />
            <TopTitles titles={byView[key].topTitles} mediumOf={mediumOf} />
            {key !== "film" && (
              <Suspense fallback={<TopEpisodes episodes={byView[key].topEpisodes} names={null} />}>
                <NamedTopEpisodes episodes={byView[key].topEpisodes} names={names} />
              </Suspense>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

/** "Your Ratings": 11 bars, one per whole number (bar n holds n.0–n.9, 10 holds 10.0), each in its band's colour
 *  with its count above it and a count for screen readers. Plain markup; the views swap at once. */
function Chart({ histogram }: { histogram: number[] }) {
  const rated = histogram.reduce((sum, count) => sum + count, 0);
  const tallest = Math.max(...histogram);
  return (
    <section className="acct-card">
      <h3 className="acct-sub">Your Ratings</h3>
      {rated === 0 ? <p className="acct-empty">No ratings yet.</p> : (
        <>
          <p className="acct-meta">{plural(rated, "rated title", "rated titles")}</p>
          <ol className="acct-chart" aria-label="Titles by your rating">
            {histogram.map((count, bucket) => (
              <li key={bucket}>
                <span className="acct-chart-plot">
                  <span className="acct-chart-count" data-zero={count === 0 || undefined} aria-hidden="true">{count}</span>
                  <span
                    className="acct-chart-bar"
                    data-band={count ? band(bucket * 10) : undefined}
                    style={count ? { height: Math.max(6, Math.round((count / tallest) * CHART_HEIGHT)) } : undefined}
                  />
                </span>
                <span className="acct-chart-tick" aria-hidden="true">{bucket}</span>
                <span className="sr-only">
                  {bucket === 10 ? "10.0" : `${bucket}.0 to ${bucket}.9`}: {plural(count, "title", "titles")}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function TopTitles({ titles, mediumOf }: { titles: View["topTitles"]; mediumOf: Map<string, string> }) {
  return (
    <section className="acct-card">
      <h3 className="acct-sub">Top 5 Titles</h3>
      {titles.length === 0 ? <p className="acct-empty">No rated titles yet.</p> : (
        <ol className="acct-top">
          {titles.map(({ entryId, mediaType, name, rating }, index) => (
            <li key={entryId}>
              <span className="acct-rank" aria-hidden="true">{index + 1}</span>
              <div>
                <p className="acct-name">
                  {mediaType === "tv" ? <Link href={`/shows/${entryId}`}>{name}</Link> : name}
                </p>
                {mediumOf.has(entryId) && <p className="acct-sub-line">{mediumOf.get(entryId)}</p>}
              </div>
              <Figure rating={rating} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function NamedTopEpisodes({ episodes, names }: { episodes: Episode[]; names: Promise<EpisodeName[]> }) {
  const found = use(names);
  return <TopEpisodes episodes={episodes} names={new Map(found.map((name) => [episodeKey(name), name]))} />;
}

function TopEpisodes({ episodes, names }: { episodes: Episode[]; names: Map<string, EpisodeName> | null }) {
  return (
    <section className="acct-card">
      <h3 className="acct-sub">Top 5 Episodes</h3>
      {episodes.length === 0 ? <p className="acct-empty">No rated episodes yet.</p> : (
        <ol className="acct-top acct-top-eps">
          {episodes.map((episode, index) => {
            const { name = null, stillUrl = null } = names?.get(episodeKey(episode)) ?? {};
            return (
              <li key={episodeKey(episode)}>
                <span className="acct-rank" aria-hidden="true">{index + 1}</span>
                <Still key={stillUrl} url={stillUrl} />
                <div>
                  <p className="acct-name"><Link href={`/shows/${episode.entryId}`}>{episode.showName}</Link></p>
                  <p className="acct-sub-line">
                    <span className="acct-code">{code(episode)}</span>{name && ` · ${name}`}
                  </p>
                </div>
                <Figure rating={episode.rating} />
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** The episode's TMDB still (decorative), or a plain tile of the same size when there's none or it fails. */
function Still({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  // An error before hydration has no listener yet: a still that already failed shows the tile too.
  useEffect(() => {
    const element = image.current;
    if (element?.complete && element.currentSrc && element.naturalWidth === 0) setFailed(true);
  }, []);
  if (!url || failed) return <span className="acct-still" aria-hidden="true" />;
  // Plain images from TMDB's image server, no Next.js optimizer (Q45), as the show page's stills.
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={image} className="acct-still" src={url} alt="" width={64} height={36} decoding="async"
    onError={() => setFailed(true)} />;
}
