ALTER TABLE "titles" ADD COLUMN "last_aired_episode_season" integer;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "last_aired_episode_number" integer;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "last_aired_episode_air_date" date;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "next_episode_season" integer;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "next_episode_number" integer;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "next_episode_air_date" date;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "airing_status" text;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "in_production" boolean;--> statement-breakpoint
ALTER TABLE "titles" ADD CONSTRAINT "titles_airing_copy_check" CHECK (("titles"."media_type" = 'tv' AND "titles"."state" = 'ok')
      OR ("titles"."last_aired_episode_season" IS NULL AND "titles"."last_aired_episode_number" IS NULL
        AND "titles"."last_aired_episode_air_date" IS NULL AND "titles"."next_episode_season" IS NULL
        AND "titles"."next_episode_number" IS NULL AND "titles"."next_episode_air_date" IS NULL
        AND "titles"."airing_status" IS NULL AND "titles"."in_production" IS NULL));