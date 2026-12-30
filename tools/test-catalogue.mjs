import { readFileSync } from "node:fs";

export const catalogue = [
  { mediaType: "movie", tmdbId: 980001, name: "Cobalt Ferry", medium: "Film" },
  { mediaType: "movie", tmdbId: 980002, name: "A Pocket of Thunder", medium: "Film" },
  { mediaType: "tv", tmdbId: 980003, name: "Lantern Bureau", medium: "TV", counts: [3, 3] },
  { mediaType: "tv", tmdbId: 980004, name: "Paper Comet Club", medium: "Anime", counts: [4] },
];

// Landing page (/) resolves fixtures/sample-library.json via TMDB on sign-out.
const sampleEntries = JSON.parse(readFileSync("fixtures/sample-library.json", "utf8")).entries;
const landingSamples = sampleEntries.map(({ mediaType, tmdbId }) => ({
  mediaType, tmdbId, name: `Sample ${tmdbId}`, medium: mediaType === "movie" ? "Film" : "TV",
}));

function seasons({ tmdbId, counts }) {
  return counts.map((episode_count, index) => {
    const season_number = index + 1;
    const id = tmdbId * 10 + season_number;
    const episodes = Array.from({ length: episode_count }, (_, i) => ({
      id: id * 10 + i + 1, show_id: tmdbId, season_number, episode_number: i + 1,
      name: `Dispatch ${season_number}.${i + 1}`, air_date: `2022-0${season_number}-0${i + 1}`,
      overview: "A strange letter arrives.", still_path: null,
    }));
    return { id, name: `Season ${season_number}`, season_number, air_date: episodes[0].air_date, episode_count, episodes };
  });
}

function title({ mediaType, tmdbId, medium, name }) {
  const anime = medium === "Anime";
  return {
    id: tmdbId, media_type: mediaType, original_language: anime ? "ja" : "en",
    origin_country: [anime ? "JP" : "US"], genre_ids: [anime ? 16 : 18],
    poster_path: null, backdrop_path: null, adult: false,
    ...(mediaType === "movie"
      ? { title: name, original_title: name, release_date: "2022-01-01" }
      : { name, original_name: name, first_air_date: "2022-01-01" }),
  };
}

export function tmdbResponse({ pathname, searchParams }) {
  if (pathname === "/3/search/multi") {
    const query = searchParams.get("query")?.trim().toLowerCase();
    const results = catalogue.filter(item => item.name.toLowerCase().includes(query)).map(title);
    return { page: 1, total_pages: 1, total_results: results.length, results };
  }
  for (const item of [...catalogue, ...landingSamples]) {
    const path = `/3/${item.mediaType}/${item.tmdbId}`;
    const lists = item.counts ? seasons(item) : [];
    const details = title(item);
    const extras = {
      translations: { translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { name: item.name, title: item.name } }] },
      alternative_titles: item.counts ? { results: [] } : { titles: [] },
    };
    for (const season of lists) {
      const key = `season/${season.season_number}`;
      if (pathname === `${path}/${key}`) return season;
      extras[key] = season;
    }
    if (pathname !== path) continue;
    details.genres = details.genre_ids.map(id => ({ id, name: id === 16 ? "Animation" : "Drama" }));
    if (item.counts) {
      details.seasons = lists.map(({ id, name, season_number, air_date, episode_count }) =>
        ({ id, name, season_number, air_date, episode_count }));
      details.status = "Ended";
      details.in_production = false;
      details.last_episode_to_air = lists.at(-1).episodes.at(-1);
      details.next_episode_to_air = null;
    }
    for (const key of searchParams.get("append_to_response")?.split(",") ?? []) {
      if (!Object.hasOwn(extras, key)) return;
      details[key] = extras[key];
    }
    return details;
  }
}
