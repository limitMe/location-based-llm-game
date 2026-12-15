-- history is an append-only ledger. The application never exposes update or
-- delete operations, and the database rejects them as a second line of defense.
CREATE OR REPLACE FUNCTION history_entries_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'history_entries is append-only; % is not allowed', TG_OP
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS history_entries_no_mutation ON history_entries;
CREATE TRIGGER history_entries_no_mutation
  BEFORE UPDATE OR DELETE ON history_entries
  FOR EACH ROW EXECUTE FUNCTION history_entries_append_only();
