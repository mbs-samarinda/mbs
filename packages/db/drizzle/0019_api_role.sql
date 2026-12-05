-- The role the API connects as. It owns nothing, so it cannot switch a trigger
-- off or change a table, and it is not a member of mbs_history_admin, so it
-- cannot run correct_history(). Migrations keep running as the owner. A
-- migration lives in Git, so it carries no password: deploy.sh sets one from
-- /opt/mbs/.env and allows the login.
DO $$
BEGIN
  CREATE ROLE mbs_api NOLOGIN;
EXCEPTION
  -- Roles belong to the cluster, so a second database on it already has one.
  WHEN duplicate_object THEN NULL;
END;
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO mbs_api;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mbs_api;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mbs_api;
--> statement-breakpoint
-- Tables and sequences a later migration creates get the same rights, or the
-- API is refused on them the moment that migration deploys.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mbs_api;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mbs_api;
--> statement-breakpoint
-- No DELETE on the append-only tables. UPDATE stays: the API locks payments
-- and documents with SELECT ... FOR UPDATE, which Postgres allows only to a
-- role that may update the table. The guard trigger still refuses the update
-- itself. A new append-only table revokes DELETE in its own migration, and
-- history/api-role.integration.test.ts fails until it does.
DO $$
DECLARE
  guarded regclass;
BEGIN
  FOR guarded IN
    SELECT DISTINCT tgrelid::regclass FROM pg_trigger
    WHERE tgfoid = 'forbid_history_change'::regproc
  LOOP
    EXECUTE format('REVOKE DELETE ON %s FROM mbs_api', guarded);
  END LOOP;
END;
$$;
