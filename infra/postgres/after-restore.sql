-- Run on mbs_core after a restore. correct_history() works only when it runs as
-- mbs_history_admin (see 0008_history_guard.sql), and a restore with
-- --no-owner leaves it owned by whoever restored it, so every correction is
-- refused. Safe to run on a restore that kept its owners.
ALTER FUNCTION correct_history(text) OWNER TO mbs_history_admin;
GRANT USAGE ON SCHEMA public TO mbs_history_admin;
GRANT INSERT ON audit_logs TO mbs_history_admin;
REVOKE EXECUTE ON FUNCTION correct_history(text) FROM PUBLIC;
