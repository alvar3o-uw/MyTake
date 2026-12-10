CREATE TABLE "titles" (
	"media_type" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"state" text NOT NULL,
	"name" text,
	"sort_name" text,
	"is_romaji" boolean,
	"year" smallint,
	"medium" text,
	"poster_path" text,
	"refreshed_at" timestamp,
	"checked_at" timestamp,
	CONSTRAINT "titles_media_type_tmdb_id_pk" PRIMARY KEY("media_type","tmdb_id"),
	CONSTRAINT "titles_media_type_check" CHECK ("titles"."media_type" IN ('movie', 'tv')),
	CONSTRAINT "titles_tmdb_id_check" CHECK ("titles"."tmdb_id" > 0),
	CONSTRAINT "titles_state_check" CHECK ("titles"."state" IN ('ok', 'gone', 'pending')),
	CONSTRAINT "titles_year_check" CHECK ("titles"."year" BETWEEN 0 AND 9999),
	CONSTRAINT "titles_medium_check" CHECK ("titles"."medium" = 'Anime'
      OR ("titles"."medium" = 'Film' AND "titles"."media_type" = 'movie')
      OR ("titles"."medium" = 'TV' AND "titles"."media_type" = 'tv')),
	CONSTRAINT "titles_poster_path_check" CHECK ("titles"."poster_path" ~* '^/[a-z0-9_.-]+[.](jpe?g|png|webp)$'),
	CONSTRAINT "titles_payload_check" CHECK ((
      "titles"."state" = 'ok' AND "titles"."name" IS NOT NULL AND "titles"."name" !~ '^[[:space:]]*$'
      AND "titles"."sort_name" IS NOT NULL AND "titles"."is_romaji" IS NOT NULL AND "titles"."medium" IS NOT NULL
      AND "titles"."refreshed_at" IS NOT NULL AND "titles"."checked_at" IS NOT NULL
    ) OR (
      "titles"."state" <> 'ok' AND "titles"."name" IS NULL AND "titles"."sort_name" IS NULL AND "titles"."is_romaji" IS NULL
      AND "titles"."year" IS NULL AND "titles"."medium" IS NULL AND "titles"."poster_path" IS NULL
      AND "titles"."refreshed_at" IS NULL AND ("titles"."state" = 'pending' OR "titles"."checked_at" IS NOT NULL)
    ))
);
--> statement-breakpoint
CREATE INDEX "titles_checked_at_idx" ON "titles" USING btree ("checked_at");--> statement-breakpoint
CREATE INDEX "titles_refreshed_at_idx" ON "titles" USING btree ("refreshed_at");--> statement-breakpoint
CREATE INDEX "entries_recent_idx" ON "entries" USING btree ("user_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "entries_rating_idx" ON "entries" USING btree ("user_id","rating" DESC NULLS LAST,"created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);