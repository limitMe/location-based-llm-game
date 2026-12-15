-- P1 turn engine support: outbox for events produced by the separate Worker
-- process and indexes used by deadline/resolution scheduling.

CREATE TABLE "event_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"event" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "event_outbox" ADD CONSTRAINT "event_outbox_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_outbox_unpublished_idx" ON "event_outbox" USING btree ("created_at") WHERE "published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "games_phase_deadline_idx" ON "games" USING btree ("phase","deadline_at");--> statement-breakpoint
CREATE INDEX "turn_resolutions_status_idx" ON "turn_resolutions" USING btree ("status","updated_at");
