CREATE TYPE "public"."binding_source" AS ENUM('claim', 'pairing');--> statement-breakpoint
CREATE TYPE "public"."fence_kind" AS ENUM('circle', 'polygon');--> statement-breakpoint
CREATE TYPE "public"."game_phase" AS ENUM('frozen', 'collecting', 'resolving', 'failed');--> statement-breakpoint
CREATE TYPE "public"."player_status" AS ENUM('unclaimed', 'active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."resolution_status" AS ENUM('pending', 'processing', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "cities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"attributes" jsonb NOT NULL,
	"is_capital" boolean DEFAULT false NOT NULL,
	"owner_player_id" uuid,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"created_turn" integer DEFAULT 1 NOT NULL,
	"updated_turn" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cities_lat_range" CHECK ("cities"."lat" >= -90 AND "cities"."lat" <= 90),
	CONSTRAINT "cities_lng_range" CHECK ("cities"."lng" >= -180 AND "cities"."lng" <= 180)
);
--> statement-breakpoint
CREATE TABLE "claim_fences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"kind" "fence_kind" NOT NULL,
	"center_lat" double precision,
	"center_lng" double precision,
	"radius_meters" double precision,
	"geometry" jsonb NOT NULL,
	"consumed_at" timestamp with time zone,
	"consumed_by_device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_bindings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"bound_via" "binding_source" NOT NULL,
	"pairing_code_id" uuid,
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"label" text NOT NULL,
	"credential_hash" text NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"theme_id" text NOT NULL,
	"theme_version" text NOT NULL,
	"game_time" text NOT NULL,
	"turn_number" integer DEFAULT 1 NOT NULL,
	"phase" "game_phase" DEFAULT 'frozen' NOT NULL,
	"state_version" integer DEFAULT 1 NOT NULL,
	"deadline_at" timestamp with time zone,
	"config" jsonb NOT NULL,
	"current_state" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "games_turn_number_positive" CHECK ("games"."turn_number" >= 1),
	CONSTRAINT "games_state_version_positive" CHECK ("games"."state_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "history_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"turn_number" integer NOT NULL,
	"game_time" text NOT NULL,
	"summary" text NOT NULL,
	"narrative" text NOT NULL,
	"events" jsonb NOT NULL,
	"order_results" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "history_entries_turn_positive" CHECK ("history_entries"."turn_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status_code" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_keys_scope_key_pk" PRIMARY KEY("scope","key")
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"attributes" jsonb NOT NULL,
	"rarity" text NOT NULL,
	"quantity" integer NOT NULL,
	"holder_type" text,
	"holder_id" uuid,
	"created_turn" integer DEFAULT 1 NOT NULL,
	"updated_turn" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_quantity_non_negative" CHECK ("items"."quantity" >= 0),
	CONSTRAINT "items_holder_pair" CHECK (("items"."holder_type" IS NULL AND "items"."holder_id" IS NULL) OR ("items"."holder_type" IS NOT NULL AND "items"."holder_id" IS NOT NULL)),
	CONSTRAINT "items_holder_type_valid" CHECK ("items"."holder_type" IS NULL OR "items"."holder_type" IN ('player', 'city', 'unit'))
);
--> statement-breakpoint
CREATE TABLE "pairing_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"created_by_device_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"consumed_by_device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"rank_level" integer DEFAULT 1 NOT NULL,
	"rank_title" text DEFAULT '' NOT NULL,
	"avatar_asset_id" text,
	"status" "player_status" DEFAULT 'unclaimed' NOT NULL,
	"attributes" jsonb NOT NULL,
	"created_turn" integer DEFAULT 1 NOT NULL,
	"updated_turn" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "players_rank_level_non_negative" CHECK ("players"."rank_level" >= 0)
);
--> statement-breakpoint
CREATE TABLE "resolution_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"resolution_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"params" jsonb,
	"prompt_text" text,
	"raw_output" text,
	"parsed_output" jsonb,
	"validation_errors" jsonb,
	"token_usage" jsonb,
	"duration_ms" integer,
	"provider_request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "turn_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"turn_number" integer NOT NULL,
	"player_id" uuid NOT NULL,
	"orders" jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"confirmed_orders" jsonb,
	"confirmed_at" timestamp with time zone,
	"confirmed_revision" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_orders_turn_positive" CHECK ("turn_orders"."turn_number" >= 1),
	CONSTRAINT "turn_orders_revision_non_negative" CHECK ("turn_orders"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "turn_participants" (
	"game_id" uuid NOT NULL,
	"turn_number" integer NOT NULL,
	"player_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_participants_game_id_turn_number_player_id_pk" PRIMARY KEY("game_id","turn_number","player_id")
);
--> statement-breakpoint
CREATE TABLE "turn_resolutions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"turn_number" integer NOT NULL,
	"status" "resolution_status" DEFAULT 'pending' NOT NULL,
	"input_snapshot" jsonb,
	"input_hash" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"last_error" jsonb,
	"result" jsonb,
	"model_profile_id" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_resolutions_turn_positive" CHECK ("turn_resolutions"."turn_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"attributes" jsonb NOT NULL,
	"type" text NOT NULL,
	"controller_player_id" uuid,
	"location_city_id" uuid,
	"lat" double precision,
	"lng" double precision,
	"created_turn" integer DEFAULT 1 NOT NULL,
	"updated_turn" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_single_location" CHECK (("units"."location_city_id" IS NOT NULL AND "units"."lat" IS NULL AND "units"."lng" IS NULL) OR ("units"."location_city_id" IS NULL AND "units"."lat" IS NOT NULL AND "units"."lng" IS NOT NULL)),
	CONSTRAINT "units_lat_range" CHECK ("units"."lat" IS NULL OR ("units"."lat" >= -90 AND "units"."lat" <= 90)),
	CONSTRAINT "units_lng_range" CHECK ("units"."lng" IS NULL OR ("units"."lng" >= -180 AND "units"."lng" <= 180))
);
--> statement-breakpoint
ALTER TABLE "cities" ADD CONSTRAINT "cities_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cities" ADD CONSTRAINT "cities_owner_player_id_players_id_fk" FOREIGN KEY ("owner_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_fences" ADD CONSTRAINT "claim_fences_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_fences" ADD CONSTRAINT "claim_fences_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_fences" ADD CONSTRAINT "claim_fences_consumed_by_device_id_devices_id_fk" FOREIGN KEY ("consumed_by_device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_bindings" ADD CONSTRAINT "device_bindings_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_bindings" ADD CONSTRAINT "device_bindings_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_bindings" ADD CONSTRAINT "device_bindings_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "history_entries" ADD CONSTRAINT "history_entries_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairing_codes" ADD CONSTRAINT "pairing_codes_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairing_codes" ADD CONSTRAINT "pairing_codes_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairing_codes" ADD CONSTRAINT "pairing_codes_created_by_device_id_devices_id_fk" FOREIGN KEY ("created_by_device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairing_codes" ADD CONSTRAINT "pairing_codes_consumed_by_device_id_devices_id_fk" FOREIGN KEY ("consumed_by_device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD CONSTRAINT "resolution_attempts_resolution_id_turn_resolutions_id_fk" FOREIGN KEY ("resolution_id") REFERENCES "public"."turn_resolutions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_orders" ADD CONSTRAINT "turn_orders_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_orders" ADD CONSTRAINT "turn_orders_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_participants" ADD CONSTRAINT "turn_participants_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_participants" ADD CONSTRAINT "turn_participants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_resolutions" ADD CONSTRAINT "turn_resolutions_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_controller_player_id_players_id_fk" FOREIGN KEY ("controller_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_location_city_id_cities_id_fk" FOREIGN KEY ("location_city_id") REFERENCES "public"."cities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cities_game_idx" ON "cities" USING btree ("game_id");--> statement-breakpoint
CREATE UNIQUE INDEX "claim_fences_game_player_uq" ON "claim_fences" USING btree ("game_id","player_id");--> statement-breakpoint
CREATE INDEX "claim_fences_game_idx" ON "claim_fences" USING btree ("game_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_bindings_device_uq" ON "device_bindings" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "device_bindings_game_player_idx" ON "device_bindings" USING btree ("game_id","player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "devices_credential_hash_uq" ON "devices" USING btree ("credential_hash");--> statement-breakpoint
CREATE INDEX "devices_game_idx" ON "devices" USING btree ("game_id");--> statement-breakpoint
CREATE UNIQUE INDEX "history_entries_game_turn_uq" ON "history_entries" USING btree ("game_id","turn_number");--> statement-breakpoint
CREATE INDEX "history_entries_game_idx" ON "history_entries" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "items_game_idx" ON "items" USING btree ("game_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pairing_codes_hash_uq" ON "pairing_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "pairing_codes_game_player_idx" ON "pairing_codes" USING btree ("game_id","player_id");--> statement-breakpoint
CREATE INDEX "players_game_idx" ON "players" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "resolution_attempts_resolution_idx" ON "resolution_attempts" USING btree ("resolution_id");--> statement-breakpoint
CREATE UNIQUE INDEX "turn_orders_game_turn_player_uq" ON "turn_orders" USING btree ("game_id","turn_number","player_id");--> statement-breakpoint
CREATE INDEX "turn_orders_game_turn_idx" ON "turn_orders" USING btree ("game_id","turn_number");--> statement-breakpoint
CREATE UNIQUE INDEX "turn_resolutions_game_turn_uq" ON "turn_resolutions" USING btree ("game_id","turn_number");--> statement-breakpoint
CREATE INDEX "units_game_idx" ON "units" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "units_controller_idx" ON "units" USING btree ("controller_player_id");--> statement-breakpoint
CREATE INDEX "units_city_idx" ON "units" USING btree ("location_city_id");