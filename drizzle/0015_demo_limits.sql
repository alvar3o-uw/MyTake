CREATE TABLE "demo_add_count" (
	"user_id" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "demo_search" (
	"id" text PRIMARY KEY NOT NULL,
	"searched_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "demo_add_count" ADD CONSTRAINT "demo_add_count_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demo_search_searched_at_idx" ON "demo_search" USING btree ("searched_at");