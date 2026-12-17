CREATE TABLE "demo_admission" (
	"id" text PRIMARY KEY NOT NULL,
	"ip_digest" text NOT NULL,
	"started_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "demo_expires_at" timestamp;--> statement-breakpoint
CREATE INDEX "demo_admission_started_at_idx" ON "demo_admission" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "user_demo_expires_at_idx" ON "user" USING btree ("demo_expires_at");