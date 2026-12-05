-- Every table's exact row count as `table <database> <schema.table> <count>`.
-- backup.sh writes these into the manifest from the dump's own snapshot, and
-- restore-drill.sh runs the same query on the restore to compare.
select concat_ws(E'\t', 'table', current_database(), n.nspname || '.' || c.relname,
  (xpath('/row/n/text()', query_to_xml(
    format('select count(*) as n from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text)
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and n.nspname not in ('pg_catalog', 'information_schema')
  and n.nspname not like 'pg_toast%'
order by 1;
