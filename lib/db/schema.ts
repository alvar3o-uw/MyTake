import { relations, sql } from "drizzle-orm";
import { pgTable, text, timestamp, date, boolean, index, integer, smallint, unique, check, bigint, primaryKey } from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  demoExpiresAt: timestamp("demo_expires_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
}, (table) => [index("user_demo_expires_at_idx").on(table.demoExpiresAt)]);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const searchRateLimit = pgTable(
  "search_rate_limit",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    operation: text("operation").notNull(),
    windowStart: bigint("window_start", { mode: "number" }).notNull(),
    count: integer("count").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.operation] })],
);

export const mailSend = pgTable(
  "mail_send",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    sentAt: bigint("sent_at", { mode: "number" }).notNull(),
  },
  (table) => [index("mail_send_sent_at_idx").on(table.sentAt)],
);

export const demoAdmission = pgTable(
  "demo_admission",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    ipDigest: text("ip_digest").notNull(),
    startedAt: timestamp("started_at").notNull(),
  },
  (table) => [index("demo_admission_started_at_idx").on(table.startedAt)],
);

export const demoSearch = pgTable(
  "demo_search",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    operation: text("operation", { enum: ["search", "lookup"] }).notNull().default("search"),
    searchedAt: timestamp("searched_at").notNull(),
  },
  (table) => [index("demo_search_operation_searched_at_idx").on(table.operation, table.searchedAt)],
);

export const demoAddCount = pgTable("demo_add_count", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  count: integer("count").notNull(),
});

export const entries = pgTable(
  "entries",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    mediaType: text("media_type", { enum: ["movie", "tv"] }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    status: text("status", { enum: ["watchlist", "watching", "watched"] }).notNull(),
    rating: smallint("rating"),
    take: text("take"),
    progressRevision: integer("progress_revision").default(0).notNull(),
    headerRevision: integer("header_revision").default(0).notNull(),
    sweepNewSeason: boolean("sweep_new_season"),
    favouriteEpisodeTmdbId: integer("favourite_episode_tmdb_id"),
    favouriteEpisodeSeason: integer("favourite_episode_season"),
    favouriteEpisodeNumber: integer("favourite_episode_number"),
    favouriteEpisodeName: text("favourite_episode_name"),
    favouriteEpisodeVerifiedAt: timestamp("favourite_episode_verified_at"),
    favouriteEpisodeObservedAt: timestamp("favourite_episode_observed_at"),
    favouriteEpisodeMissing: boolean("favourite_episode_missing"),
    favouriteSeasonTmdbId: integer("favourite_season_tmdb_id"),
    favouriteSeasonNumber: integer("favourite_season_number"),
    favouriteSeasonVerifiedAt: timestamp("favourite_season_verified_at"),
    favouriteSeasonObservedAt: timestamp("favourite_season_observed_at"),
    favouriteSeasonMissing: boolean("favourite_season_missing"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (table) => [
    unique("entries_user_title_unique").on(table.userId, table.mediaType, table.tmdbId),
    index("entries_recent_idx").on(table.userId, table.createdAt.desc().nullsFirst(), table.id.desc().nullsFirst()),
    index("entries_rating_idx").on(
      table.userId, table.rating.desc().nullsLast(), table.createdAt.desc().nullsFirst(), table.id.desc().nullsFirst(),
    ),
    check("entries_media_type_check", sql`${table.mediaType} IN ('movie', 'tv')`),
    check("entries_tmdb_id_check", sql`${table.tmdbId} > 0`),
    check("entries_status_check", sql`${table.status} IN ('watchlist', 'watching', 'watched')`),
    check("entries_rating_check", sql`${table.rating} IS NULL OR ${table.rating} BETWEEN 0 AND 100`),
    check("entries_take_length_check", sql`${table.take} IS NULL OR char_length(${table.take}) <= 500`),
    check("entries_watchlist_rating_check", sql`${table.status} <> 'watchlist' OR ${table.rating} IS NULL`),
    check("entries_watchlist_take_check", sql`${table.status} <> 'watchlist' OR ${table.take} IS NULL`),
    check("entries_sweep_notice_check", sql`${table.sweepNewSeason} IS NULL OR (${table.mediaType} = 'tv' AND ${table.status} = 'watching')`),
    check("entries_favourites_status_check", sql`(${table.mediaType} = 'tv' AND ${table.status} <> 'watchlist')
      OR (${table.favouriteEpisodeTmdbId} IS NULL AND ${table.favouriteSeasonTmdbId} IS NULL)`),
    check("entries_favourite_episode_check", sql`${table.favouriteEpisodeTmdbId} > 0
      AND ${table.favouriteEpisodeSeason} >= 1 AND ${table.favouriteEpisodeNumber} >= 1
      AND (${table.favouriteEpisodeTmdbId} IS NULL) = (${table.favouriteEpisodeObservedAt} IS NULL)
      AND (${table.favouriteEpisodeSeason} IS NULL) = (${table.favouriteEpisodeNumber} IS NULL)
      AND (${table.favouriteEpisodeSeason} IS NULL) = (${table.favouriteEpisodeVerifiedAt} IS NULL)
      AND (${table.favouriteEpisodeName} IS NULL OR ${table.favouriteEpisodeVerifiedAt} IS NOT NULL)
      AND (${table.favouriteEpisodeMissing} IS NULL OR ${table.favouriteEpisodeObservedAt} IS NOT NULL)
      AND (${table.favouriteEpisodeVerifiedAt} IS NULL OR (${table.favouriteEpisodeMissing} IS NOT TRUE
        AND ${table.favouriteEpisodeVerifiedAt} IS NOT DISTINCT FROM ${table.favouriteEpisodeObservedAt}))`),
    check("entries_favourite_season_check", sql`${table.favouriteSeasonTmdbId} > 0 AND ${table.favouriteSeasonNumber} >= 1
      AND (${table.favouriteSeasonTmdbId} IS NULL) = (${table.favouriteSeasonObservedAt} IS NULL)
      AND (${table.favouriteSeasonNumber} IS NULL) = (${table.favouriteSeasonVerifiedAt} IS NULL)
      AND (${table.favouriteSeasonMissing} IS NULL OR ${table.favouriteSeasonObservedAt} IS NOT NULL)
      AND (${table.favouriteSeasonVerifiedAt} IS NULL OR (${table.favouriteSeasonMissing} IS NOT TRUE
        AND ${table.favouriteSeasonVerifiedAt} IS NOT DISTINCT FROM ${table.favouriteSeasonObservedAt}))`),
  ],
);

export const episodeTicks = pgTable(
  "episode_ticks",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    entryId: text("entry_id").notNull().references(() => entries.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    tmdbEpisodeId: integer("tmdb_episode_id").notNull(),
    seasonNumber: integer("season_number"),
    episodeNumber: integer("episode_number"),
    rating: smallint("rating"),
    tickedAt: timestamp("ticked_at").defaultNow().notNull(),
    verifiedAt: timestamp("verified_at"),
    missingAt: timestamp("missing_at"),
  },
  (table) => [
    unique("episode_ticks_entry_episode_unique").on(table.entryId, table.tmdbEpisodeId),
    index("episode_ticks_entry_numbers_idx").on(table.entryId, table.seasonNumber, table.episodeNumber),
    index("episode_ticks_user_id_idx").on(table.userId),
    check("episode_ticks_tmdb_episode_id_check", sql`${table.tmdbEpisodeId} > 0`),
    check("episode_ticks_season_number_check", sql`${table.seasonNumber} >= 1`),
    check("episode_ticks_episode_number_check", sql`${table.episodeNumber} >= 1`),
    check("episode_ticks_rating_check", sql`${table.rating} BETWEEN 0 AND 100`),
    check("episode_ticks_copy_check", sql`(${table.seasonNumber} IS NULL) = (${table.episodeNumber} IS NULL)
      AND (${table.seasonNumber} IS NULL) = (${table.verifiedAt} IS NULL)`),
  ],
);

export const seasonRatings = pgTable(
  "season_ratings",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    entryId: text("entry_id").notNull().references(() => entries.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    tmdbSeasonId: integer("tmdb_season_id").notNull(),
    seasonNumber: integer("season_number"),
    verifiedAt: timestamp("verified_at"),
    rating: smallint("rating").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
  },
  (table) => [
    unique("season_ratings_entry_season_unique").on(table.entryId, table.tmdbSeasonId),
    index("season_ratings_user_id_idx").on(table.userId),
    check("season_ratings_tmdb_season_id_check", sql`${table.tmdbSeasonId} > 0`),
    check("season_ratings_season_number_check", sql`${table.seasonNumber} >= 1`),
    check("season_ratings_copy_check", sql`(${table.seasonNumber} IS NULL) = (${table.verifiedAt} IS NULL)`),
    check("season_ratings_rating_check", sql`${table.rating} BETWEEN 0 AND 100`),
  ],
);

export const titles = pgTable(
  "titles",
  {
    mediaType: text("media_type", { enum: ["movie", "tv"] }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    state: text("state", { enum: ["ok", "gone", "pending"] }).notNull(),
    name: text("name"),
    sortName: text("sort_name"),
    isRomaji: boolean("is_romaji"),
    year: smallint("year"),
    medium: text("medium", { enum: ["Film", "TV", "Anime"] }),
    posterPath: text("poster_path"),
    lastAiredSeason: smallint("last_aired_season"),
    seasonCount: smallint("season_count"),
    lastAiredEpisodeSeason: integer("last_aired_episode_season"),
    lastAiredEpisodeNumber: integer("last_aired_episode_number"),
    lastAiredEpisodeAirDate: date("last_aired_episode_air_date"),
    nextEpisodeSeason: integer("next_episode_season"),
    nextEpisodeNumber: integer("next_episode_number"),
    nextEpisodeAirDate: date("next_episode_air_date"),
    airingStatus: text("airing_status"),
    inProduction: boolean("in_production"),
    refreshedAt: timestamp("refreshed_at"),
    checkedAt: timestamp("checked_at"),
    progressAttemptedAt: timestamp("progress_attempted_at"),
    progressCheckedAt: timestamp("progress_checked_at"),
    progressWasAiring: boolean("progress_was_airing"),
    progressLastSeason: integer("progress_last_season"),
    progressLastEpisode: integer("progress_last_episode"),
  },
  (table) => [
    primaryKey({ columns: [table.mediaType, table.tmdbId] }),
    index("titles_checked_at_idx").on(table.checkedAt),
    index("titles_refreshed_at_idx").on(table.refreshedAt),
    check("titles_media_type_check", sql`${table.mediaType} IN ('movie', 'tv')`),
    check("titles_tmdb_id_check", sql`${table.tmdbId} > 0`),
    check("titles_state_check", sql`${table.state} IN ('ok', 'gone', 'pending')`),
    check("titles_year_check", sql`${table.year} BETWEEN 0 AND 9999`),
    check("titles_medium_check", sql`${table.medium} = 'Anime'
      OR (${table.medium} = 'Film' AND ${table.mediaType} = 'movie')
      OR (${table.medium} = 'TV' AND ${table.mediaType} = 'tv')`),
    check("titles_poster_path_check", sql`${table.posterPath} ~* '^/[a-z0-9_.-]+[.](jpe?g|png|webp)$'`),
    check("titles_last_aired_season_check", sql`${table.lastAiredSeason} >= 1`),
    check("titles_season_count_check", sql`${table.seasonCount} >= 0`),
    check("titles_season_summary_check", sql`(${table.mediaType} = 'tv' AND ${table.state} = 'ok')
      OR (${table.lastAiredSeason} IS NULL AND ${table.seasonCount} IS NULL)`),
    check("titles_airing_copy_check", sql`(${table.mediaType} = 'tv' AND ${table.state} = 'ok')
      OR (${table.lastAiredEpisodeSeason} IS NULL AND ${table.lastAiredEpisodeNumber} IS NULL
        AND ${table.lastAiredEpisodeAirDate} IS NULL AND ${table.nextEpisodeSeason} IS NULL
        AND ${table.nextEpisodeNumber} IS NULL AND ${table.nextEpisodeAirDate} IS NULL
        AND ${table.airingStatus} IS NULL AND ${table.inProduction} IS NULL)`),
    check("titles_payload_check", sql`(
      ${table.state} = 'ok' AND ${table.name} IS NOT NULL AND ${table.name} !~ '^[[:space:]]*$'
      AND ${table.sortName} IS NOT NULL AND ${table.isRomaji} IS NOT NULL AND ${table.medium} IS NOT NULL
      AND ${table.refreshedAt} IS NOT NULL AND ${table.checkedAt} IS NOT NULL
    ) OR (
      ${table.state} <> 'ok' AND ${table.name} IS NULL AND ${table.sortName} IS NULL AND ${table.isRomaji} IS NULL
      AND ${table.year} IS NULL AND ${table.medium} IS NULL AND ${table.posterPath} IS NULL
      AND ${table.refreshedAt} IS NULL AND (${table.state} = 'pending' OR ${table.checkedAt} IS NOT NULL)
    )`),
  ],
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));
