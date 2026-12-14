ALTER TABLE "entries" ADD COLUMN "sweep_new_season" boolean;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "progress_attempted_at" timestamp;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "progress_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "progress_was_airing" boolean;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "progress_last_season" integer;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "progress_last_episode" integer;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_sweep_notice_check" CHECK ("entries"."sweep_new_season" IS NULL OR ("entries"."media_type" = 'tv' AND "entries"."status" = 'watching'));