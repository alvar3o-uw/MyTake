CREATE TABLE "mail_send" (
	"id" text PRIMARY KEY NOT NULL,
	"sent_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mail_send_sent_at_idx" ON "mail_send" USING btree ("sent_at");