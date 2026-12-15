-- P2: OpenAI-compatible provider profiles, encrypted secret vault and
-- token/cost audit columns on resolution attempts.

CREATE TABLE "model_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"base_url" text DEFAULT '' NOT NULL,
	"model" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"timeout_seconds" integer DEFAULT 60 NOT NULL,
	"secret_ref" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_profiles_timeout_positive" CHECK ("timeout_seconds" > 0)
);
--> statement-breakpoint
CREATE TABLE "model_secrets" (
	"ref" text PRIMARY KEY NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"auth_tag" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"last4" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotated_at" timestamp with time zone,
	CONSTRAINT "model_secrets_key_version_positive" CHECK ("key_version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD COLUMN "repair_round" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD COLUMN "input_tokens" integer;
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD COLUMN "output_tokens" integer;
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD COLUMN "total_tokens" integer;
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD COLUMN "estimated_cost_usd" double precision;
--> statement-breakpoint
CREATE INDEX "resolution_attempts_created_idx" ON "resolution_attempts" USING btree ("created_at");
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD CONSTRAINT "resolution_attempts_repair_round_non_negative" CHECK ("repair_round" >= 0);
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD CONSTRAINT "resolution_attempts_tokens_non_negative" CHECK (("input_tokens" IS NULL OR "input_tokens" >= 0) AND ("output_tokens" IS NULL OR "output_tokens" >= 0) AND ("total_tokens" IS NULL OR "total_tokens" >= 0));
--> statement-breakpoint
ALTER TABLE "resolution_attempts" ADD CONSTRAINT "resolution_attempts_cost_non_negative" CHECK ("estimated_cost_usd" IS NULL OR "estimated_cost_usd" >= 0);
