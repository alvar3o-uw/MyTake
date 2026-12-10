import { relations, sql } from "drizzle-orm";
import { pgTable, text, timestamp, boolean, index, integer, smallint, unique, check, bigint, primaryKey } from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
});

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
    refreshedAt: timestamp("refreshed_at"),
    checkedAt: timestamp("checked_at"),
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
