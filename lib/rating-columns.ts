export type CopiedEpisodeRating = {
  tmdbEpisodeId: number; seasonNumber: number; episodeNumber: number; rating: number;
};
export type RatingCell = Pick<CopiedEpisodeRating, "tmdbEpisodeId" | "episodeNumber"> & (
  { state: "rated"; rating: number } | { state: "unrated" | "unaired"; rating: null }
);
export type RatingColumn = { seasonNumber: number; firstEpisodeNumber: number; unavailable: boolean; cells: RatingCell[]; fetchedAt?: Date };

const rowsPerColumn = 25;

export function wrapColumns(seasonNumber: number, cells: RatingCell[]): RatingColumn[] {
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
