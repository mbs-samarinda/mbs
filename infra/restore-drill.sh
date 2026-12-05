#!/usr/bin/env bash
# Restores the newest complete backup, both databases and every file its
# `files` rows name, into a throwaway Postgres and a throwaway S3 store. It fails
# unless every row count and every file matches what backup.sh recorded.
#
#   ./restore-drill.sh <path-to-age-identity> [stamp]
#
# Needs bash, docker, age and the aws CLI, and this script's own folder of the
# repo. It reads the backup bucket's address and key from $MBS_ROOT/.env
# (default /opt/mbs/.env): a folder holding only a .env with BACKUP_BUCKET,
# AWS_ENDPOINT, AWS_ACCESS_KEY_ID and AWS_ACCESS_SECRET is enough. It touches
# nothing running: both containers are `docker run --rm` and go when it exits,
# with its scratch folder, which holds decrypted files while it runs. So it can
# run on any machine, and a laptop is better than the 4 GB box.
#
# READ THIS BEFORE COPYING THE KEY ANYWHERE.
#
# The previous iteration's backup job was not broken. It ran nightly, it
# encrypted, it uploaded, and every run reported success right up to the
# rebuild. It still produced nothing recoverable, because the only copy of its
# key sat on the machine the backups existed to survive. A restore drill would
# have passed too, as long as it ran on that box.
#
# So a drill that uses a key already sitting in /opt/mbs proves the wrong thing.
# It has to use the key as stored off-box. This script refuses an identity file
# under /opt/mbs for exactly that reason.
set -euo pipefail

readonly USAGE="usage: restore-drill.sh <path-to-age-identity> [stamp]"
readonly IDENTITY=${1:?$USAGE}
readonly WANT=${2:-}
HERE=$(dirname "$(readlink -f "$0")")
readonly HERE
readonly STARTED=$SECONDS

# shellcheck source=lib.sh
source "$HERE/lib.sh"

identity_path=$(readlink -f "$IDENTITY")
case $identity_path in
  "$ROOT"/* | /opt/mbs/*)
    echo "Refusing: $identity_path is on the box this backup exists to survive." >&2
    echo "Bring the identity from where it is actually stored, and remove it after." >&2
    exit 1
    ;;
esac
[[ -r $identity_path ]] || {
  echo "Cannot read $identity_path" >&2
  exit 1
}

: "${BACKUP_BUCKET:?$ENV_FILE needs BACKUP_BUCKET}"
: "${AWS_ENDPOINT:?$ENV_FILE needs AWS_ENDPOINT}"
use_aws

# The same Postgres production runs, so a dump from it always restores.
PG_IMAGE=$(grep -m 1 -oE 'postgres@sha256:[0-9a-f]{64}' "$HERE/compose.prod.yml")
readonly PG_IMAGE
readonly STORE_IMAGE=chrislusf/seaweedfs:3.97
readonly PG=mbs-drill-pg-$$ STORE=mbs-drill-store-$$
STORE_SECRET=$(openssl rand -hex 16)
readonly STORE_SECRET
work=$(mktemp -d)
readonly work

cleanup() {
  # -v: removing a --rm container by hand keeps its anonymous volumes, and
  # each holds a whole restore.
  docker rm -fv "$PG" "$STORE" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

from_backup() { aws --endpoint-url "$AWS_ENDPOINT" "$@"; }
to_store() {
  AWS_ACCESS_KEY_ID=drill AWS_SECRET_ACCESS_KEY=$STORE_SECRET AWS_DEFAULT_REGION=us-east-1 \
    aws --endpoint-url "http://127.0.0.1:$store_port" "$@"
}
sql() { docker exec -i "$PG" psql -U mbs -v ON_ERROR_STOP=1 -qAtX "$@"; }
decrypt() { age -d -i "$identity_path" "$@" 2> >(grep -v pq-warning >&2); }

wait_until() {
  local what=$1 deadline=$((SECONDS + 90))
  shift
  until "$@" >/dev/null 2>&1; do
    ((SECONDS < deadline)) || {
      echo "$what never became ready" >&2
      exit 1
    }
    sleep 1
  done
}

echo "== newest complete backup in $BACKUP_BUCKET"
names=$(from_backup s3 ls "s3://$BACKUP_BUCKET/" | awk '{print $4}')
# A manifest is written last, so only a night that finished has one.
if [[ -n $WANT ]]; then
  stamp=$WANT
else
  stamp=$(sed -nE 's/^manifest-(.*)\.tsv\.age$/\1/p' <<<"$names" | sort | tail -1)
fi
for name in "manifest-$stamp.tsv.age" "mbs_core-$stamp.dump.age" "mbs_cms-$stamp.dump.age"; do
  grep -qxF "$name" <<<"$names" || {
    echo "No $name in $BACKUP_BUCKET" >&2
    exit 1
  }
done
echo "   $stamp"

manifest=$(from_backup s3 cp "s3://$BACKUP_BUCKET/manifest-$stamp.tsv.age" - | decrypt)

echo "== starting a throwaway Postgres and S3 store"
docker run --rm -d --name "$PG" -e POSTGRES_USER=mbs -e POSTGRES_DB=postgres \
  -e POSTGRES_PASSWORD="$STORE_SECRET" "$PG_IMAGE" >/dev/null
# SeaweedFS's defaults reserve 30 GB volumes and stop writing below 1% free,
# which a laptop's disk can refuse outright. 64 MB volumes, as many as fit.
docker run --rm -d --name "$STORE" -p 127.0.0.1::8333 \
  -e AWS_ACCESS_KEY_ID=drill -e AWS_SECRET_ACCESS_KEY="$STORE_SECRET" \
  "$STORE_IMAGE" server -s3 -dir=/data -ip=0.0.0.0 \
  -master.volumeSizeLimitMB=64 -volume.max=0 -volume.minFreeSpace=256MiB >/dev/null
# Over TCP: the image's first-boot server listens on its socket only, and
# answers there before it restarts as the real one.
wait_until postgres docker exec "$PG" pg_isready -h 127.0.0.1 -U mbs
store_port=$(docker port "$STORE" 8333/tcp | head -1 | sed 's/.*://')
# Checked before made, so a try that made it but timed out is not retried into
# BucketAlreadyOwnedByYou until the deadline.
make_bucket() { to_store s3api head-bucket --bucket mbss-ppdb || to_store s3 mb s3://mbss-ppdb; }
wait_until "S3 store" make_bucket
# SeaweedFS makes buckets before it can store anything in them.
store_writable() {
  to_store s3 cp - s3://mbss-ppdb/.ready </dev/null && to_store s3 rm s3://mbss-ppdb/.ready
}
wait_until "S3 store" store_writable

echo "== restoring both databases"
sql -d postgres -c "create database mbs_core" -c "create database mbs_cms"
sql -d postgres <"$HERE/postgres/restore-roles.sql"
for db in mbs_core mbs_cms; do
  from_backup s3 cp "s3://$BACKUP_BUCKET/$db-$stamp.dump.age" - \
    | decrypt \
    | docker exec -i "$PG" pg_restore -U mbs -d "$db" --exit-on-error
  echo "   $db ok"
done

echo "== making correct_history() usable again"
sql -d mbs_core <"$HERE/postgres/after-restore.sql"
owner=$(sql -d mbs_core -c "select proowner::regrole from pg_proc where proname = 'correct_history'")
[[ $owner == mbs_history_admin ]] || {
  echo "correct_history is owned by $owner, not mbs_history_admin" >&2
  exit 1
}
sql -d mbs_core -c "begin" -c "select correct_history('restore drill')" -c "rollback" >/dev/null
# The guard has to still refuse a plain change. Only checkable with a row.
if [[ $(sql -d mbs_core -c "select count(*) from audit_logs") != 0 ]] &&
  sql -d mbs_core -c "update audit_logs set action = action where id = (select id from audit_logs limit 1)" >/dev/null 2>&1; then
  echo "audit_logs accepted an update after the restore; the history guard is off" >&2
  exit 1
fi
echo "   owned by $owner, a correction runs, a plain update is refused"

problems=()

echo "== comparing row counts"
expected_counts=$(awk -F'\t' '$1 == "table"' <<<"$manifest" | sort)
# Every dump has tables, so a manifest without counts would pass by comparing
# nothing.
[[ -n $expected_counts ]] || problems+=("the manifest has no row counts")
restored_counts=$(for db in mbs_core mbs_cms; do sql -d "$db" <"$HERE/postgres/count-rows.sql"; done | sort)
while IFS=$'\t' read -r _ db table count; do
  restored=$(awk -F'\t' -v db="$db" -v t="$table" '$2 == db && $3 == t { print $4 }' <<<"$restored_counts")
  problems+=("$db $table: backup counted $count rows, restore has ${restored:-no table}")
done < <(comm -23 <(printf '%s\n' "$expected_counts") <(printf '%s\n' "$restored_counts") | grep .)
awk -F'\t' 'NF { printf "   %-8s %-42s %s rows\n", $2, $3, $4 }' <<<"$expected_counts"
echo "   $(grep -c . <<<"$expected_counts" || true) tables"

echo "== restoring files"
expected_objects=$(awk -F'\t' '$1 == "object"' <<<"$manifest" | cut -f2- | sort)
failed_keys=$(awk -F'\t' '$1 == "failed"' <<<"$manifest" | cut -f2-)
from_backup s3 sync --only-show-errors "s3://$BACKUP_BUCKET/files/" "$work/sealed/"
mkdir -p "$work/open"
while IFS=$'\t' read -r key _; do
  [[ -n $key ]] || continue
  # Keys come from the manifest, and this writes to the disk by them.
  if [[ $key == /* || /$key/ == */../* ]]; then
    problems+=("refusing a key that leaves the scratch folder: $key")
  elif [[ ! -f $work/sealed/$key.age ]] && grep -qxF -- "$key" <<<"$failed_keys"; then
    problems+=("backup.sh could not copy this that night, and no later night has: files/$key.age")
  elif [[ ! -f $work/sealed/$key.age ]]; then
    problems+=("not in the backup: files/$key.age")
  else
    mkdir -p "$(dirname "$work/open/$key")"
    decrypt -o "$work/open/$key" "$work/sealed/$key.age" </dev/null
  fi
done <<<"$expected_objects"
to_store s3 sync --only-show-errors "$work/open/" s3://mbss-ppdb/
restored_objects=$(to_store s3api list-objects-v2 --bucket mbss-ppdb \
  --query 'Contents[].[Key, Size]' --output text | grep -v '^None$' | sort || true)
while IFS=$'\t' read -r key size; do
  problems+=("missing or the wrong size in the restored store: $key ($size bytes)")
done < <(comm -23 <(printf '%s\n' "$expected_objects") <(printf '%s\n' "$restored_objects") | grep .)
echo "   $(grep -c . <<<"$restored_objects" || true) of $(grep -c . <<<"$expected_objects" || true) objects," \
  "$(awk -F'\t' '{ n += $2 } END { print n + 0 }' <<<"$restored_objects") of" \
  "$(awk -F'\t' '{ n += $2 } END { print n + 0 }' <<<"$expected_objects") bytes"

echo "== checking every files row has its object"
file_rows=$(sql -d mbs_core -c "select object_key || E'\t' || byte_size from files" | sort)
while IFS=$'\t' read -r key size; do
  problems+=("files row without its object: $key ($size bytes)")
done < <(comm -23 <(printf '%s\n' "$file_rows") <(printf '%s\n' "$restored_objects") | grep .)
echo "   $(grep -c . <<<"$file_rows" || true) rows"

if ((${#problems[@]} > 0)); then
  echo
  echo "== DRILL FAILED: ${#problems[@]} problem(s)" >&2
  printf '   %s\n' "${problems[@]}" >&2
  exit 1
fi
echo
echo "== drill passed in $((SECONDS - STARTED))s: $stamp restores with every row and file."
echo "   Remove $identity_path from this machine now."
