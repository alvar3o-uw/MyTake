import "server-only";

import { hasAired } from "./show-progress";
import type { SeasonEpisodes } from "./tmdb";

export type CopiedEpisodeRating = {
  tmdbEpisodeId: number; seasonNumber: number; episodeNumber: number; rating: number;
};
type RatingCell = Pick<CopiedEpisodeRating, "tmdbEpisodeId" | "episodeNumber"> & (
  { state: "rated"; rating: number } | { state: "unrated" | "unaired"; rating: null }
);
type RatingColumn = { seasonNumber: number; firstEpisodeNumber: number; unavailable: boolean; cells: RatingCell[] };

const rowsPerColumn = 25;

function wrapColumns(seasonNumber: number, cells: RatingCell[]): RatingColumn[] {
  const seasonFirstEpisodeNumber = cells.reduce((first, cell) => Math.min(first, cell.episodeNumber), Infinity);
  const columns = new Map<number, RatingColumn>();
  for (const cell of cells) {
    const firstEpisodeNumber = seasonFirstEpisodeNumber
      + Math.floor((cell.episodeNumber - seasonFirstEpisodeNumber) / rowsPerColumn) * rowsPerColumn;
    let column = columns.get(firstEpisodeNumber);
    if (!column) {
      column = { seasonNumber, firstEpisodeNumber, unavailable: false, cells: [] };
      columns.set(firstEpisodeNumber, column);
    }
    column.cells.push(cell);
  }
  return [...columns.values()];
}

export function catalogueRatingColumns(
  seasons: { seasonNumber: number; airedCount: number | null }[],
  lists: Map<number, SeasonEpisodes>, today: string, ratings: Map<number, number>,
): RatingColumn[] {
  return seasons.flatMap(({ seasonNumber, airedCount }) => {
    const list = lists.get(seasonNumber);
    if (!list) return [{ seasonNumber, firstEpisodeNumber: 1, unavailable: true, cells: [] }];
    if (!airedCount) return [];
    return wrapColumns(seasonNumber, list.episodes.map(({ id, episodeNumber, airDate }): RatingCell => {
      const position = { tmdbEpisodeId: id, episodeNumber };
      if (!hasAired(airDate, today)) return { ...position, state: "unaired", rating: null };
      const rating = ratings.get(id);
      return rating === undefined ? { ...position, state: "unrated", rating: null } : { ...position, state: "rated", rating };
    }));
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
