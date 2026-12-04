CREATE TABLE "search_rate_limit" (
	"user_id" text NOT NULL,
	"operation" text NOT NULL,
	"window_start" bigint NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "search_rate_limit_user_id_operation_pk" PRIMARY KEY("user_id","operation")
);
--> statement-breakpoint
ALTER TABLE "search_rate_limit" ADD CONSTRAINT "search_rate_limit_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;