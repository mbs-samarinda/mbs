// One process for infra/backup.sh's whole night, rather than aws CLI processes
// per file: those cost about a second of CPU each just to start, which made a
// first night of 2,500 files take over an hour on a 2 vCPU box.
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";

import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Encrypter } from "age-encryption";

type PpdbObject = { key: string; size: number };

const TRIES = 3;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function required(name: string): string {
  return process.env[name] || fail(`${name} is not set.`);
}

function client(endpoint: string, region: string, accessKeyId: string, secretAccessKey: string) {
  return new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    // A streamed body cannot be sent twice, so a retry is always the whole copy,
    // below.
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 60_000 },
  });
}

function parse(input: string): PpdbObject[] {
  return input
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [key, size, extra] = line.split("\t");
      const bytes = Number(size);
      if (!key || extra !== undefined || !Number.isSafeInteger(bytes) || bytes < 0) {
        fail(`Not a key<TAB>size line: ${JSON.stringify(line)}`);
      }
      return { key, size: bytes };
    });
}

// The upload's length is fixed before the first byte is read, so a download cut
// short must fail the copy here rather than reach the bucket.
function exactly(size: number) {
  let seen = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > size) throw new Error(`the object is longer than its row's ${size} bytes`);
      controller.enqueue(chunk);
    },
    flush() {
      if (seen !== size) throw new Error(`got ${seen} of ${size} bytes`);
    },
  });
}

const ppdbBucket = required("S3_BUCKET");
const backupBucket = required("BACKUP_BUCKET");
const ppdb = client(
  required("S3_ENDPOINT"),
  process.env.S3_REGION || "us-east-1",
  required("S3_ACCESS_KEY"),
  required("S3_SECRET_KEY"),
);
const backup = client(
  required("AWS_ENDPOINT"),
  required("AWS_DEFAULT_REGION"),
  required("AWS_ACCESS_KEY_ID"),
  required("AWS_SECRET_ACCESS_KEY"),
);
const encrypter = new Encrypter();
try {
  encrypter.addRecipient(required("BACKUP_AGE_RECIPIENT"));
} catch (error) {
  fail(`BACKUP_AGE_RECIPIENT is not an age recipient: ${String(error)}`);
}
const parallel = Number(process.env.BACKUP_PARALLEL || 4);
if (!Number.isSafeInteger(parallel) || parallel < 1) fail("BACKUP_PARALLEL must be 1 or more.");

// A single PUT with a known length either stores the whole object or nothing,
// so nothing ever sits under its final name half-written.
async function copy({ key, size }: PpdbObject) {
  const abort = new AbortController();
  // pipe() leaves the request open when its source fails, so the upload is
  // aborted by hand and this keeps the reason.
  let cause: unknown;
  try {
    const { Body } = await ppdb.send(new GetObjectCommand({ Bucket: ppdbBucket, Key: key }), {
      abortSignal: abort.signal,
    });
    if (!Body) throw new Error("the bucket sent no body");
    const sealed = await encrypter.encrypt(Body.transformToWebStream().pipeThrough(exactly(size)));
    const body = Readable.fromWeb(sealed).once("error", (error) => {
      cause = error;
      abort.abort();
    });
    await backup.send(
      new PutObjectCommand({
        Bucket: backupBucket,
        Key: `files/${key}.age`,
        Body: body,
        ContentLength: sealed.size(size),
      }),
      { abortSignal: abort.signal },
    );
  } catch (error) {
    throw cause ?? error;
  } finally {
    abort.abort();
  }
}

// A row whose object is gone fails the same way every try, and says nothing
// about whether the backup bucket is up.
type Outcome = "copied" | "failed" | "missing";

async function copyWithRetries(object: PpdbObject): Promise<Outcome> {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    try {
      await copy(object);
      return "copied";
    } catch (error) {
      if (error instanceof NoSuchKey) {
        console.error(`   FAILED ${object.key}: its files row has no object in the bucket`);
        return "missing";
      }
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`   try ${attempt} of ${object.key} failed: ${reason}`);
      if (attempt < TRIES) await sleep(attempt * 10_000);
    }
  }
  console.error(`   FAILED ${object.key}`);
  return "failed";
}

// A backup bucket that is down fails every file. Each failure costs 30 s of
// retries, so a first night of thousands of files would hold the lock for
// hours and block the next night. Past this many in a row, give up on the rest.
const GIVE_UP_AFTER = 10;

const objects = parse(await text(process.stdin));
const queue = objects.values();
const failed: string[] = [];
let failuresInARow = 0;
await Promise.all(
  Array.from({ length: parallel }, async () => {
    for (const object of queue) {
      if (failuresInARow >= GIVE_UP_AFTER) {
        failed.push(object.key);
        continue;
      }
      const outcome = await copyWithRetries(object);
      if (outcome === "copied") failuresInARow = 0;
      if (outcome === "failed") failuresInARow++;
      if (outcome !== "copied") failed.push(object.key);
    }
  }),
);
if (failuresInARow >= GIVE_UP_AFTER) {
  console.error(`   stopped after ${GIVE_UP_AFTER} files failed in a row`);
}
if (failed.length > 0) process.stdout.write(`${failed.join("\n")}\n`);
console.error(`   copied ${objects.length - failed.length} of ${objects.length}`);
