-- Relax the default GPS claim accuracy threshold from 50 m to 1000 m for
-- existing games that still use the previous default.
UPDATE "games"
SET "config" = jsonb_set("config", '{claimMaxAccuracyMeters}', '1000'::jsonb)
WHERE ("config"->>'claimMaxAccuracyMeters')::double precision = 50;
