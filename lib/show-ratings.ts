import "server-only";

import { wrapColumns, type CopiedEpisodeRating, type RatingCell, type RatingColumn } from "./rating-columns";
import { hasAired } from "./show-progress";
import type { SeasonEpisodes } from "./tmdb";

export type { CopiedEpisodeRating } from "./rating-columns";

export function catalogueRatingColumns(
  seasons: { seasonNumber: number; airedCount: number | null }[],
  lists: Map<number, SeasonEpisodes>, today: string, ratings: Map<number, number>,
): RatingColumn[] {
  return seasons.flatMap<RatingColumn>(({ seasonNumber, airedCount }) => {
    const list = lists.get(seasonNumber);
    if (!list) return [{ seasonNumber, firstEpisodeNumber: 1, unavailable: true, cells: [] }];
    if (!airedCount) return [];
    return wrapColumns(seasonNumber, list.episodes.map(({ id, episodeNumber, airDate }): RatingCell => {
      const position = { tmdbEpisodeId: id, episodeNumber };
      if (!hasAired(airDate, today)) return { ...position, state: "unaired", rating: null };
      const rating = ratings.get(id);
      return rating === undefined ? { ...position, state: "unrated", rating: null } : { ...position, state: "rated", rating };
    })).map(column => ({ ...column, fetchedAt: list.fetchedAt }));
  });
}

export function copiedRatingColumns(ratings: CopiedEpisodeRating[]): RatingColumn[] {
  const seasons = new Map<number, RatingCell[]>();
  for (const { seasonNumber, ...rating } of ratings) {
    const cell = { ...rating, state: "rated" } as const;
    const cells = seasons.get(seasonNumber);
    if (cells) cells.push(cell);
    else seasons.set(seasonNumber, [cell]);
  }
  return [...seasons].flatMap(([seasonNumber, cells]) => wrapColumns(seasonNumber, cells));
}
