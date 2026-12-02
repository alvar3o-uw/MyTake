CREATE TABLE "entries" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"media_type" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"status" text NOT NULL,
	"rating" smallint,
	"take" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "entries_user_title_unique" UNIQUE("user_id","media_type","tmdb_id"),
	CONSTRAINT "entries_media_type_check" CHECK ("entries"."media_type" IN ('movie', 'tv')),
	CONSTRAINT "entries_tmdb_id_check" CHECK ("entries"."tmdb_id" > 0),
	CONSTRAINT "entries_status_check" CHECK ("entries"."status" IN ('watchlist', 'watching', 'watched')),
	CONSTRAINT "entries_rating_check" CHECK ("entries"."rating" IS NULL OR "entries"."rating" BETWEEN 0 AND 100),
	CONSTRAINT "entries_take_length_check" CHECK ("entries"."take" IS NULL OR char_length("entries"."take") <= 500),
	CONSTRAINT "entries_watchlist_rating_check" CHECK ("entries"."status" <> 'watchlist' OR "entries"."rating" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;