-- Initial sphere-of-influence polygon for each player, supplied by the game seed.
ALTER TABLE "players" ADD COLUMN "territory" jsonb;
