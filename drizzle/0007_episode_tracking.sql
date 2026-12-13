CREATE TABLE "episode_ticks" (
	"id" text PRIMARY KEY NOT NULL,
	"entry_id" text NOT NULL,
	"user_id" text NOT NULL,
	"tmdb_episode_id" integer NOT NULL,
	"season_number" integer,
	"episode_number" integer,
	"ticked_at" timestamp DEFAULT now() NOT NULL,
	"verified_at" timestamp,
	CONSTRAINT "episode_ticks_entry_episode_unique" UNIQUE("entry_id","tmdb_episode_id"),
	CONSTRAINT "episode_ticks_tmdb_episode_id_check" CHECK ("episode_ticks"."tmdb_episode_id" > 0),
	CONSTRAINT "episode_ticks_season_number_check" CHECK ("episode_ticks"."season_number" >= 1),
	CONSTRAINT "episode_ticks_episode_number_check" CHECK ("episode_ticks"."episode_number" >= 1),
	CONSTRAINT "episode_ticks_copy_check" CHECK (("episode_ticks"."season_number" IS NULL) = ("episode_ticks"."episode_number" IS NULL)
      AND ("episode_ticks"."season_number" IS NULL) = ("episode_ticks"."verified_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "season_ratings" (
	"id" text PRIMARY KEY NOT NULL,
	"entry_id" text NOT NULL,
	"user_id" text NOT NULL,
	"tmdb_season_id" integer NOT NULL,
	"season_number" integer,
	"verified_at" timestamp,
	"rating" smallint NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "season_ratings_entry_season_unique" UNIQUE("entry_id","tmdb_season_id"),
	CONSTRAINT "season_ratings_tmdb_season_id_check" CHECK ("season_ratings"."tmdb_season_id" > 0),
	CONSTRAINT "season_ratings_season_number_check" CHECK ("season_ratings"."season_number" >= 1),
	CONSTRAINT "season_ratings_copy_check" CHECK (("season_ratings"."season_number" IS NULL) = ("season_ratings"."verified_at" IS NULL)),
	CONSTRAINT "season_ratings_rating_check" CHECK ("season_ratings"."rating" BETWEEN 0 AND 100)
);
--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "progress_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "last_aired_season" smallint;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "season_count" smallint;--> statement-breakpoint
ALTER TABLE "episode_ticks" ADD CONSTRAINT "episode_ticks_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_ticks" ADD CONSTRAINT "episode_ticks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_ratings" ADD CONSTRAINT "season_ratings_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_ratings" ADD CONSTRAINT "season_ratings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "episode_ticks_entry_numbers_idx" ON "episode_ticks" USING btree ("entry_id","season_number","episode_number");--> statement-breakpoint
ALTER TABLE "titles" ADD CONSTRAINT "titles_last_aired_season_check" CHECK ("titles"."last_aired_season" >= 1);--> statement-breakpoint
ALTER TABLE "titles" ADD CONSTRAINT "titles_season_count_check" CHECK ("titles"."season_count" >= 0);--> statement-breakpoint
ALTER TABLE "titles" ADD CONSTRAINT "titles_season_summary_check" CHECK (("titles"."media_type" = 'tv' AND "titles"."state" = 'ok')
      OR ("titles"."last_aired_season" IS NULL AND "titles"."season_count" IS NULL));
--> statement-breakpoint
UPDATE titles
SET refreshed_at = LEAST(refreshed_at, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '8 days')
WHERE media_type = 'tv' AND state = 'ok';
