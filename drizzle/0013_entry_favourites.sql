ALTER TABLE "entries" ADD COLUMN "favourite_episode_tmdb_id" integer;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_episode_season" integer;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_episode_number" integer;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_episode_name" text;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_episode_verified_at" timestamp;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_episode_observed_at" timestamp;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_episode_missing" boolean;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_season_tmdb_id" integer;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_season_number" integer;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_season_verified_at" timestamp;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_season_observed_at" timestamp;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "favourite_season_missing" boolean;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_favourites_status_check" CHECK (("entries"."media_type" = 'tv' AND "entries"."status" <> 'watchlist')
      OR ("entries"."favourite_episode_tmdb_id" IS NULL AND "entries"."favourite_season_tmdb_id" IS NULL));--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_favourite_episode_check" CHECK ("entries"."favourite_episode_tmdb_id" > 0
      AND "entries"."favourite_episode_season" >= 1 AND "entries"."favourite_episode_number" >= 1
      AND ("entries"."favourite_episode_tmdb_id" IS NULL) = ("entries"."favourite_episode_observed_at" IS NULL)
      AND ("entries"."favourite_episode_season" IS NULL) = ("entries"."favourite_episode_number" IS NULL)
      AND ("entries"."favourite_episode_season" IS NULL) = ("entries"."favourite_episode_verified_at" IS NULL)
      AND ("entries"."favourite_episode_name" IS NULL OR "entries"."favourite_episode_verified_at" IS NOT NULL)
      AND ("entries"."favourite_episode_missing" IS NULL OR "entries"."favourite_episode_observed_at" IS NOT NULL)
      AND ("entries"."favourite_episode_verified_at" IS NULL OR ("entries"."favourite_episode_missing" IS NOT TRUE
        AND "entries"."favourite_episode_verified_at" IS NOT DISTINCT FROM "entries"."favourite_episode_observed_at")));--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_favourite_season_check" CHECK ("entries"."favourite_season_tmdb_id" > 0 AND "entries"."favourite_season_number" >= 1
      AND ("entries"."favourite_season_tmdb_id" IS NULL) = ("entries"."favourite_season_observed_at" IS NULL)
      AND ("entries"."favourite_season_number" IS NULL) = ("entries"."favourite_season_verified_at" IS NULL)
      AND ("entries"."favourite_season_missing" IS NULL OR "entries"."favourite_season_observed_at" IS NOT NULL)
      AND ("entries"."favourite_season_verified_at" IS NULL OR ("entries"."favourite_season_missing" IS NOT TRUE
        AND "entries"."favourite_season_verified_at" IS NOT DISTINCT FROM "entries"."favourite_season_observed_at")));