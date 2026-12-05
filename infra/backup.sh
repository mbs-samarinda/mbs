#!/usr/bin/env bash
# One night's backup: both databases and the PPDB bucket's files, encrypted,
# off the VPS.
#
# Installed by infra/install-backup-cron.sh and run from cron. Also safe to run
# by hand — it names every object by timestamp, so nothing is overwritten.
#
# Everything is piped straight through age into the upload. Nothing unencrypted
# ever touches the disk, and a 58 GB box never has to hold a copy.
#
# One run writes, under BACKUP_BUCKET:
#   mbs_core-<stamp>.dump.age, mbs_cms-<stamp>.dump.age
#   files/<object key>.age    one per PPDB object, copied once and kept
#   manifest-<stamp>.tsv.age  written last: the row counts each dump holds,
#                             every object key and size the night saw, and
#                             any file it could not copy
# A manifest exists only for a night whose dumps finished, so it is what
# restore-drill.sh looks for, and it is what pairs a dump with its files.
#
# The knowledge repo's `docs/deployment.md` is blunt about what counts as
# evidence here: "A restore drill, not a successful backup command, proves
# recovery works." See infra/restore-drill.sh, and read the warning in it about
# where the key lives.
set -euo pipefail

# shellcheck source=lib.sh
source "${MBS_ROOT:-/opt/mbs}/lib.sh"
require_images_file

# The public half of the age key, and only the public half. The box can encrypt
# with this and cannot decrypt anything — which is the whole point: the previous
# iteration's backups are unrecoverable because the only copy of its private key
# sat on the machine the backups existed to survive.
: "${BACKUP_AGE_RECIPIENT:?$ENV_FILE needs BACKUP_AGE_RECIPIENT (age public key)}"
: "${BACKUP_BUCKET:?$ENV_FILE needs BACKUP_BUCKET}"
: "${AWS_ENDPOINT:?$ENV_FILE needs AWS_ENDPOINT}"
: "${AWS_ACCESS_KEY_ID:?$ENV_FILE needs AWS_ACCESS_KEY_ID}"
: "${AWS_ACCESS_SECRET:?$ENV_FILE needs AWS_ACCESS_SECRET}"
: "${S3_ENDPOINT:?$ENV_FILE needs S3_ENDPOINT}"
: "${S3_BUCKET:?$ENV_FILE needs S3_BUCKET}"
: "${S3_ACCESS_KEY:?$ENV_FILE needs S3_ACCESS_KEY}"
: "${S3_SECRET_KEY:?$ENV_FILE needs S3_SECRET_KEY}"
use_aws

# A second run would copy the same files twice and could prune under the first.
# Its own lock file, not deploy.sh's lock on $ROOT, so a deploy never waits
# behind the first night's full copy.
# Read-only, so a run by hand can share the file that cron's root run made.
readonly LOCK=$ROOT/.backup.lock
[[ -e $LOCK ]] || : >"$LOCK"
exec 8<"$LOCK"
flock -n 8 || {
  echo "Another backup.sh is still running. Nothing was done; run this again once it ends." >&2
  exit 1
}

# Below the site's own processes, so the first night's full copy does not slow
# pages. nice cannot reach pg_dump, which runs inside the postgres container.
renice -n 10 -p $$ >/dev/null
# A hint only: a kernel without I/O priorities must not cost the night.
ionice -c 2 -n 7 -p $$ 2>/dev/null || true

STAMP=$(date -u +%Y-%m-%dT%H:%M:%SZ)
readonly STAMP
SET=("mbs_core-$STAMP.dump.age" "mbs_cms-$STAMP.dump.age" "manifest-$STAMP.tsv.age")
# How many files copy at once. Each copy is three aws processes and an age, on
# a 2 vCPU box that is also serving. Most nights copy only a handful.
readonly PARALLEL=${BACKUP_PARALLEL:-2}

to_backup() { aws --endpoint-url "$AWS_ENDPOINT" "$@"; }
# The API's own key, so the box holds no second credential for the bucket that
# holds children's documents. Passed through the environment, never argv.
from_ppdb() {
  AWS_ACCESS_KEY_ID=$S3_ACCESS_KEY AWS_SECRET_ACCESS_KEY=$S3_SECRET_KEY \
    AWS_DEFAULT_REGION=${S3_REGION:-us-east-1} aws --endpoint-url "$S3_ENDPOINT" "$@"
}

# Tells an outside monitor how the night went, if BACKUP_PING_URL is set. A
# monitor that hears nothing alerts too, which covers the failures that happen
# before this point. The URL works like a password, so it is never printed and
# reaches curl on stdin rather than as an argument anyone can read in `ps`.
# A ping that fails only warns, so the monitor can never fail a good backup.
ping_monitor() {
  [[ -n ${BACKUP_PING_URL:-} ]] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null -K - <<<"url = \"${BACKUP_PING_URL%/}$1\"" ||
    echo "   could not reach the backup monitor" >&2
}
on_exit() {
  local status=$? name
  ((status == 0)) && return 0
  # `aws s3 cp -` uploads whatever it was handed, so a pg_dump that dies
  # mid-stream leaves a truncated dump that sorts newest. The whole night goes,
  # so no half of it can pass for a backup. Files already copied stay: each is
  # whole or was removed by its own copy.
  if ((${#SET[@]} > 0)); then
    echo "== FAILED — removing this run's dumps and manifest" >&2
    for name in "${SET[@]}"; do
      to_backup s3 rm "s3://$BACKUP_BUCKET/$name" >/dev/null 2>&1 || true
    done
  fi
  ping_monitor /fail
  return "$status"
}
trap on_exit EXIT

manifest=$(printf 'format\t1\nstamp\t%s\n' "$STAMP")

# Dumps one database, and counts its rows from the same snapshot the dump reads,
# so the drill can compare counts while the API keeps writing.
dump() {
  local db=$1 snapshot line
  local object="s3://$BACKUP_BUCKET/$db-$STAMP.dump.age"
  echo "== $db -> $object"
  coproc SNAPSHOT { "${COMPOSE[@]}" exec -T postgres psql -U mbs -d "$db" -qAtX -v ON_ERROR_STOP=1; }
  # Copied, because bash unsets SNAPSHOT the moment the session exits.
  local pid=$SNAPSHOT_PID to=${SNAPSHOT[1]} from=${SNAPSHOT[0]}
  echo "begin isolation level repeatable read read only; select pg_export_snapshot();" >&"$to"
  read -r -t 60 snapshot <&"$from"
  { cat "$ROOT/postgres/count-rows.sql"; echo "select 'end';"; } >&"$to"
  while read -r -t 60 line <&"$from" && [[ $line != end ]]; do
    manifest+=$'\n'$line
  done
  [[ $line == end ]] || {
    echo "   could not count $db's rows" >&2
    return 1
  }

  # -Fc, so a restore can be selective rather than depending on psql replaying a
  # whole script.
  "${COMPOSE[@]}" exec -T postgres pg_dump -U mbs -Fc --snapshot="$snapshot" "$db" \
    | age -r "$BACKUP_AGE_RECIPIENT" \
    | to_backup s3 cp --only-show-errors - "$object"

  # pg_dump took the snapshot when it started, so the session ending early
  # since then cannot have changed the dump.
  printf 'commit;\n\\q\n' 2>/dev/null 1>&"$to" || true
  wait "$pid" || true
  echo "   ok"
}

# Through a .part name, renamed only once whole. A download cut short still
# encrypts and uploads cleanly, and under its final name it would count as
# copied and never be sent again. Prints the key when every try failed, and
# still exits 0, so one bad file never stops the others.
copy_file() {
  set -euo pipefail
  local key=$1 try
  local target="s3://$BACKUP_BUCKET/files/$key.age"
  for try in 1 2 3; do
    if from_ppdb s3 cp --only-show-errors "s3://$S3_BUCKET/$key" - \
      | age -r "$BACKUP_AGE_RECIPIENT" \
      | to_backup s3 cp --only-show-errors - "$target.part" &&
      to_backup s3 mv --only-show-errors "$target.part" "$target"; then
      return 0
    fi
    ((try == 3)) || sleep $((try * 10))
  done
  echo "   FAILED $key" >&2
  to_backup s3 rm --only-show-errors "$target.part" >/dev/null 2>&1 || true
  printf '%s\n' "$key"
}

dump mbs_core

# Listed after mbs_core's snapshot. The API writes a `files` row only once its
# object is in the bucket, and never deletes an object, so this listing holds
# every key that dump can name.
echo "== listing s3://$S3_BUCKET"
objects=$(from_ppdb s3api list-objects-v2 --bucket "$S3_BUCKET" \
  --query 'Contents[].[Key, Size]' --output text)
[[ $objects == None ]] && objects=
if [[ -n $objects ]] && grep -qvP '^[^\t\x00-\x1f]+\t[0-9]+$' <<<"$objects"; then
  echo "   a key in s3://$S3_BUCKET has a tab or newline in it; this script cannot name it safely" >&2
  exit 1
fi
echo "   $(grep -c . <<<"$objects" || true) objects"

dump mbs_cms

# A key never changes once written, so a file is copied once and kept. Only
# keys without a copy yet are sent, which is every key on the first night and
# the day's uploads after that.
echo "== copying new files to s3://$BACKUP_BUCKET/files/"
copied=$(to_backup s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix files/ \
  --query 'Contents[].[Key]' --output text)
# Left by a copy that died with its run. The lock above means no copy is
# writing one now.
grep '^files/.*\.age\.part$' <<<"$copied" | while read -r part; do
  echo "   rm stale $part"
  to_backup s3 rm --only-show-errors "s3://$BACKUP_BUCKET/$part"
done || true
new=$(awk -F'\t' 'NR == FNR { have[$1] = 1; next }
  NF == 2 && !(("files/" $1 ".age") in have) { print $1 }' \
  <(printf '%s\n' "$copied") <(printf '%s\n' "$objects"))
echo "   $(grep -c . <<<"$new" || true) new"
failed=
if [[ -n $new ]]; then
  export -f copy_file to_backup from_ppdb
  failed=$(tr '\n' '\0' <<<"$new" | xargs -0 -r -n 1 -P "$PARALLEL" bash -c 'copy_file "$1"' _)
fi

if [[ -n $objects ]]; then
  manifest+=$'\n'$(awk '{ print "object\t" $0 }' <<<"$objects")
fi
# The dumps are whole, so a file that would not copy keeps the night. The drill
# names these keys, and tomorrow's run tries them again.
if [[ -n $failed ]]; then
  manifest+=$'\n'$(awk '{ print "failed\t" $0 }' <<<"$failed")
fi
echo "== manifest -> s3://$BACKUP_BUCKET/manifest-$STAMP.tsv.age"
printf '%s\n' "$manifest" \
  | age -r "$BACKUP_AGE_RECIPIENT" \
  | to_backup s3 cp --only-show-errors - "s3://$BACKUP_BUCKET/manifest-$STAMP.tsv.age"
# The night is whole from here. A prune that fails still alerts, and deletes
# none of it.
SET=()

# Retention. Without it the bucket grows forever, and the bill with it.
readonly KEEP_DAYS=${BACKUP_KEEP_DAYS:-30}
cutoff=$(date -u -d "$KEEP_DAYS days ago" +%Y-%m-%d)
echo "== pruning backups older than $cutoff"

# Deliberately strict, because this deletes objects and `mbss-ppdb` in the same
# account holds real applicant PII. Nothing is removed unless its name is
# exactly a dump or manifest this script produces, so a mis-set BACKUP_BUCKET
# deletes nothing rather than something irreplaceable. The five
# `mbss-<ISO>Z.dump.age` objects from the previous iteration do not match
# either — they are unrecoverable ciphertext and removing them is a deliberate,
# separate act. files/ is never pruned: each file is stored once, and every
# later manifest still names it.
readonly NAME_RE='^(mbs_core|mbs_cms|manifest)-([0-9]{4}-[0-9]{2}-[0-9]{2})T[0-9]{2}:[0-9]{2}:[0-9]{2}Z\.(dump|tsv)\.age$'

to_backup s3 ls "s3://$BACKUP_BUCKET/" \
  | awk '{print $4}' \
  | { grep -E "$NAME_RE" || true; } \
  | while read -r name; do
    # Not a ${name%%...} trim: the database prefix contains a hyphen of its own,
    # so the date has to be matched rather than cut at the first separator.
    day=$(sed -E "s/$NAME_RE/\\2/" <<<"$name")
    # Lexicographic comparison, which is what ISO 8601 dates are for.
    if [[ $day < $cutoff ]]; then
      echo "   rm $name"
      to_backup s3 rm --only-show-errors "s3://$BACKUP_BUCKET/$name"
    fi
  done

if [[ -n $failed ]]; then
  echo "== $(grep -c . <<<"$failed") file(s) did not copy; the dumps and manifest are kept" >&2
  exit 1
fi
ping_monitor ""
echo "== done $STAMP"
