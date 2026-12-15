-- Items belong directly to a player (faction) instead of a polymorphic holder.
-- Migrate player-held items as-is, city-held items to the city owner, and
-- unit-held items to the unit controller. Unaligned items keep NULL.
ALTER TABLE "items" ADD COLUMN "owner_player_id" uuid;

UPDATE "items"
SET "owner_player_id" = "holder_id"
WHERE "holder_type" = 'player';

UPDATE "items"
SET "owner_player_id" = (
  SELECT "cities"."owner_player_id"
  FROM "cities"
  WHERE "cities"."id" = "items"."holder_id"
)
WHERE "holder_type" = 'city';

UPDATE "items"
SET "owner_player_id" = (
  SELECT "units"."controller_player_id"
  FROM "units"
  WHERE "units"."id" = "items"."holder_id"
)
WHERE "holder_type" = 'unit';

ALTER TABLE "items"
  ADD CONSTRAINT "items_owner_player_id_players_id_fk"
  FOREIGN KEY ("owner_player_id") REFERENCES "public"."players"("id")
  ON DELETE set null ON UPDATE no action;

ALTER TABLE "items" DROP CONSTRAINT "items_holder_pair";
ALTER TABLE "items" DROP CONSTRAINT "items_holder_type_valid";
ALTER TABLE "items" DROP COLUMN "holder_type";
ALTER TABLE "items" DROP COLUMN "holder_id";

CREATE INDEX "items_owner_idx" ON "items" USING btree ("owner_player_id");
