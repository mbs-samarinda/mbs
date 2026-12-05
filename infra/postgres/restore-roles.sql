-- Roles belong to the cluster, not to a dump, so a fresh cluster lacks the ones
-- the dumps are owned by or grant to, and pg_restore stops at the first GRANT.
-- Run before restoring. Passwords are not part of a backup: set them after,
-- and mbs_api's by running deploy.sh.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'mbs_history_admin') THEN
    CREATE ROLE mbs_history_admin NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'mbs_api') THEN
    CREATE ROLE mbs_api NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'mbs_cms') THEN
    CREATE ROLE mbs_cms NOLOGIN;
  END IF;
END;
$$;
