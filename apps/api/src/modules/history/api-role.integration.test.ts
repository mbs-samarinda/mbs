import { createSessionConnection } from "@mbs/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.DATABASE_URL ?? "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core";
const owner = createSessionConnection(url);
const apiUrl = new URL(url);
apiUrl.username = "mbs_api";
apiUrl.password = "mbs_api_test";
const api = createSessionConnection(apiUrl.toString());
const NOT_ALLOWED = "42501";

beforeAll(async () => {
  await owner.unsafe("alter role mbs_api with login password 'mbs_api_test'");
});

// Roles outlive the test database, so the login with a password written here
// must not outlive the run.
afterAll(async () => {
  await api.end();
  await owner.unsafe("alter role mbs_api with nologin password null");
  await owner.end();
});

async function refusal(query: Promise<unknown>) {
  return query.then(
    () => null,
    (error: unknown) => (error instanceof Error && "code" in error ? error.code : error),
  );
}

describe("the mbs_api role the API connects as", () => {
  it("owns nothing and holds no way around the history guard", async () => {
    const [role] = await owner`
      select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls,
        pg_has_role('mbs_api', 'mbs_history_admin', 'member') as history_admin,
        has_function_privilege('mbs_api', 'correct_history(text)', 'execute') as corrects
      from pg_roles where rolname = 'mbs_api'
    `;
    expect(role).toEqual({
      rolsuper: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolbypassrls: false,
      history_admin: false,
      corrects: false,
    });

    const owned = await owner`
      select relname as name from pg_class where relowner = 'mbs_api'::regrole
      union all select proname from pg_proc where proowner = 'mbs_api'::regrole
      union all select nspname from pg_namespace where nspowner = 'mbs_api'::regrole
      union all select typname from pg_type where typowner = 'mbs_api'::regrole
    `;
    expect(owned).toEqual([]);
  });

  it("may read and write every table, and delete from none that keeps history", async () => {
    const tables = await owner<
      { table: string; writes: boolean; deletes: boolean; guarded: boolean }[]
    >`
      select c.relname as table,
        -- One privilege per call: a list passes when any one of them is held.
        has_table_privilege('mbs_api', c.oid, 'select')
          and has_table_privilege('mbs_api', c.oid, 'insert')
          and has_table_privilege('mbs_api', c.oid, 'update') as writes,
        has_table_privilege('mbs_api', c.oid, 'delete') as deletes,
        exists (
          select 1 from pg_trigger t
          where t.tgrelid = c.oid and t.tgfoid = 'forbid_history_change'::regproc
        ) as guarded
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
    `;
    expect(tables.length).toBeGreaterThan(20);
    expect(tables.filter((row) => !row.writes).map((row) => row.table)).toEqual([]);
    expect(tables.filter((row) => row.guarded && row.deletes).map((row) => row.table)).toEqual([]);
    expect(tables.filter((row) => row.guarded).length).toBeGreaterThan(10);
  });

  it("cannot switch the guard off, run a correction or delete history", async () => {
    expect(await refusal(api`alter table audit_logs disable trigger all`)).toBe(NOT_ALLOWED);
    expect(await refusal(api`select correct_history('from the api')`)).toBe(NOT_ALLOWED);
    expect(await refusal(api`delete from audit_logs`)).toBe(NOT_ALLOWED);
    expect(await refusal(api`truncate application_events`)).toBe(NOT_ALLOWED);
  });

  it("can still lock an append-only row the way payment review does", async () => {
    const rollback = new Error("rollback");
    const locked = api.begin(async (tx) => {
      await tx`select id from payments limit 1 for update`;
      await tx`insert into audit_logs (actor_type, action, entity_type, entity_id)
        values ('SYSTEM', 'role.checked', 'database', 'mbs_core')`;
      throw rollback;
    });
    await expect(locked).rejects.toBe(rollback);
  });
});
