DROP INDEX "demo_search_searched_at_idx";--> statement-breakpoint
ALTER TABLE "demo_search" ADD COLUMN "operation" text DEFAULT 'search' NOT NULL;--> statement-breakpoint
CREATE INDEX "demo_search_operation_searched_at_idx" ON "demo_search" USING btree ("operation","searched_at");--> statement-breakpoint
CREATE INDEX "episode_ticks_user_id_idx" ON "episode_ticks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "season_ratings_user_id_idx" ON "season_ratings" USING btree ("user_id");