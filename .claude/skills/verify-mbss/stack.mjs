#!/usr/bin/env node
// Starts, checks and stops one isolated MBSS stack for verification: a
// throwaway Postgres container, a Mailpit container that catches every email,
// a bucket container, the API, Strapi, the profile site, the parent app and the
// committee app, each on its own port and fed only the environment written
// here. The apps' own .env files fill in anything not set, so every key they
// read is set explicitly. Plain Node, so it runs the same on Linux, macOS and
// Windows; the few OS differences live in the "processes and ports" section.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `usage: node .claude/skills/verify-mbss/stack.mjs <command>

  up                 start a new run, print its id when ready
  doctor [run]       read-only: is this run worth driving?
  admin  [run]       create a Strapi admin and print its login
  env    [run] [--shell posix|powershell]
                     print the run's URLs and paths as shell assignments
  api-off [run]      stop only the API (to see pages with it unreachable)
  api-on  [run]      start the API again and wait for /health
  mail-off [run]     stop Mailpit (to see the outbox retry)
  mail-on  [run]     start Mailpit again, empty, on the same ports
  bucket-off [run]   stop the bucket (to see an upload fail)
  bucket-on  [run]   start the bucket again, empty, on the same port
  sim [run] -- <args>  run ppdb-sim with the run's API config
  down   [run]       stop what this run started, keep the evidence

[run] defaults to the newest run under $MBS_VERIFY_ROOT that this checkout
started and that is still up.`;

const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
// Physical path: it is compared with a process's working directory, which
// never holds symlinks.
const REPO = fs.realpathSync.native(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."),
);
const ROOT =
  process.env.MBS_VERIFY_ROOT ?? (WIN ? path.join(os.tmpdir(), "mbs-verify") : "/tmp/mbs-verify");
const MAILPIT_IMAGE = "axllent/mailpit:v1.34.0";
const BUCKET_IMAGE = "chrislusf/seaweedfs:3.97";
const BUCKET_NAME = "mbss-ppdb";
const BUCKET_KEY = "mbs_verify";
const BUCKET_SECRET = "mbs_verify_secret";
const CMS_DB_PASSWORD = "mbs_cms_verify";
const CORE_DB_PASSWORD = "mbs_verify";

class Die extends Error {}
const die = (message) => {
  throw new Die(message);
};
const log = (message) => console.error(`stack: ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Teardown runs from a signal handler, so it must not yield to the event loop.
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// pnpm is a .cmd shim on Windows, which Node only starts through a shell.
// Every pnpm argument here is a plain word, so joining them is safe.
function command(cmd, args) {
  if (cmd === "node") return [process.execPath, args, {}];
  if (WIN && cmd === "pnpm") return [[cmd, ...args].join(" "), [], { shell: true }];
  return [cmd, args, {}];
}

function exec(cmd, args, options = {}) {
  const [file, argv, extra] = command(cmd, args);
  return spawnSync(file, argv, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...extra,
    ...options,
  });
}

function must(cmd, args, options) {
  const result = exec(cmd, args, options);
  if (result.status !== 0) {
    die(`${cmd} ${args[0]} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  }
  return result;
}

// Runs to completion with both streams in logs/<name>.log; returns the exit code.
function execLogged(cmd, args, { cwd, env, name, append = false }) {
  const out = fs.openSync(path.join(state.logs, `${name}.log`), append ? "a" : "w");
  try {
    return exec(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", out, out],
    }).status;
  } finally {
    fs.closeSync(out);
  }
}

// GET that may send its own Host header, which fetch() drops. Any failure is
// status 0.
function get(url, { headers = {}, timeout = 10_000 } = {}) {
  return new Promise((resolve) => {
    const request = http.get(url, { headers, timeout }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      response.on("error", () => resolve({ status: 0, body: "" }));
    });
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve({ status: 0, body: "" }));
  });
}
const ok = ({ status }) => status >= 200 && status < 400;

// --- processes and ports: every OS difference is in this section -------------

// Windows' process table: id, parent, creation time and command line.
function windowsProcesses() {
  const script =
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | ForEach-Object { " +
    "[pscustomobject]@{ pid = $_.ProcessId; parent = $_.ParentProcessId; " +
    "born = if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() } else { '' }; " +
    "cmd = [string]$_.CommandLine } })";
  const result = exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  return JSON.parse(result.stdout || "[]");
}

function processes() {
  if (WIN) return windowsProcesses();
  return exec("ps", ["-A", "-ww", "-o", "pid=,command="])
    .stdout.split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, cmd]) => ({ pid: Number(pid), cmd }));
}

// Windows offers no other process's working directory; callers fall back to
// the command line, which holds the checkout path for every app binary.
function cwdOf(pid) {
  if (WIN) return undefined;
  if (MAC) {
    const out = exec("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]).stdout ?? "";
    return /^n(.*)$/m.exec(out)?.[1];
  }
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

// `netstat -ano` rows: proto, local, foreign, [state], pid. The state word is
// translated on non-English Windows, so a listener is told by its foreign
// port 0 instead.
function netstatListeners(text, port) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter(([proto, local, foreign]) => {
      return proto === "TCP" && local?.endsWith(`:${port}`) && foreign?.endsWith(":0");
    })
    .map((columns) => Number(columns.at(-1)));
}

function listenerPids(port) {
  if (WIN) return netstatListeners(exec("netstat", ["-ano"]).stdout ?? "", port);
  const lsof = exec("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  if (!lsof.error) return lsof.stdout.split(/\s+/).filter(Boolean).map(Number);
  const ss = exec("ss", ["-Htlnp", `sport = :${port}`]).stdout ?? "";
  return [...ss.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]));
}

// A connect, not a bind: on macOS a bind to 127.0.0.1 succeeds while Docker
// holds *:port. Vite on "localhost" may listen on ::1 only, so try both.
function accepts(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host, timeout: 1000 });
    const answer = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.on("connect", () => answer(true));
    socket.on("timeout", () => answer(false));
    socket.on("error", () => answer(false));
  });
}
async function portBusy(port) {
  const answers = await Promise.all([accepts(port, "127.0.0.1"), accepts(port, "::1")]);
  return answers.includes(true);
}

// Each app is started as the root of its own process tree, and `down` kills
// exactly that tree. On POSIX the root leads a process group. Windows has no
// groups and reuses ids quickly, so the root's creation time is kept too and
// must still match before anything is killed.
const groupFile = (name) => path.join(state.scratch, `${name}.pid`);
function readGroup(name) {
  try {
    const group = JSON.parse(fs.readFileSync(groupFile(name), "utf8"));
    // A missing id must never become 0: signalling -0 hits our own group.
    return Number.isInteger(group.pid) && group.pid > 1 ? group : undefined;
  } catch {
    return undefined;
  }
}

function groupAlive(name) {
  const group = readGroup(name);
  if (!group) return false;
  if (WIN) return windowsProcesses().some((p) => p.pid === group.pid && p.born === group.born);
  try {
    process.kill(-group.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startGroup(name) {
  const { dir, env, cmd } = services[name];
  const out = fs.openSync(path.join(state.logs, `${name}.log`), "a");
  const [file, argv, extra] = command(cmd[0], cmd.slice(1));
  const child = spawn(file, argv, {
    cwd: path.join(REPO, dir),
    env: { ...process.env, ...env },
    stdio: ["ignore", out, out],
    detached: true,
    windowsHide: true,
    ...extra,
  });
  fs.closeSync(out);
  child.on("error", (error) => log(`${name}: ${error.message}`));
  child.unref();
  if (!child.pid) die(`${name} did not start; see ${state.logs}/${name}.log`);
  const born = WIN ? windowsProcesses().find((p) => p.pid === child.pid)?.born : undefined;
  fs.writeFileSync(groupFile(name), JSON.stringify({ pid: child.pid, born }));
}

// TERM, up to 10 s to exit, then KILL. Windows has no TERM for a console app
// it did not attach to, so it goes straight to taskkill.
function stopGroup(name) {
  const group = readGroup(name);
  if (!group || !groupAlive(name)) return;
  if (WIN) {
    exec("taskkill", ["/PID", String(group.pid), "/T", "/F"]);
  } else {
    try {
      process.kill(-group.pid, "SIGTERM");
    } catch {
      return;
    }
    for (let i = 0; i < 20 && groupAlive(name); i++) sleepSync(500);
    try {
      process.kill(-group.pid, "SIGKILL");
    } catch {}
  }
  log(`stopped ${name} (process group ${group.pid})`);
}

function portOwned(name) {
  const group = readGroup(name);
  if (!group) return false;
  const pids = listenerPids(services[name].port);
  if (!WIN) {
    return pids.some((pid) => {
      return Number(exec("ps", ["-o", "pgid=", "-p", String(pid)]).stdout.trim()) === group.pid;
    });
  }
  const table = new Map(windowsProcesses().map((p) => [p.pid, p]));
  return pids.some((pid) => {
    for (let p = table.get(pid), hops = 0; p && hops < 50; p = table.get(p.parent), hops++) {
      if (p.pid === group.pid) return p.born === group.born;
    }
    return false;
  });
}

// A second next or strapi in the same app folder would share .next/dev (which
// holds a lockfile), .strapi, dist and public/uploads.
function heldInCheckout() {
  const fold = (s) => (WIN ? s.toLowerCase() : s);
  const app = (name) => path.join(REPO, "apps", name);
  const bins = ["profile", "cms"].map((name) => fold(path.join(app(name), "node_modules")));
  const inApp = (pid, name) => {
    const cwd = cwdOf(pid);
    return cwd !== undefined && fold(cwd) === fold(app(name));
  };
  return processes()
    .filter(({ pid, cmd }) => {
      if (pid === process.pid) return false;
      return (
        bins.some((bin) => fold(cmd).includes(bin)) ||
        (cmd.includes("next") && inApp(pid, "profile")) ||
        (cmd.includes("strapi") && inApp(pid, "cms"))
      );
    })
    .map(({ pid }) => pid);
}

// --- the run -----------------------------------------------------------------

let state;
let services;

const vite = (port) => ["pnpm", "exec", "vite", "--port", String(port), "--strictPort"];

// What each app runs and with which environment, built from the run's state.
function buildServices(s) {
  const { ports: p, secrets: k } = s;
  const viteEnv = { API_ORIGIN: `http://127.0.0.1:${p.api}` };
  const api = {
    DATABASE_URL: `postgres://mbs:${CORE_DB_PASSWORD}@127.0.0.1:${p.pg}/mbs_core`,
    NODE_ENV: "development",
    LOG_LEVEL: "info",
    PORT: String(p.api),
    BETTER_AUTH_SECRET: k.auth,
    GOOGLE_CLIENT_ID: "verify-placeholder",
    GOOGLE_CLIENT_SECRET: "verify-placeholder",
    FAMILY_APP_URL: `http://localhost:${p.admission}`,
    ADMIN_APP_URL: `http://localhost:${p.admin}`,
    S3_ENDPOINT: `http://127.0.0.1:${p.bucket}`,
    S3_BUCKET: BUCKET_NAME,
    S3_ACCESS_KEY: BUCKET_KEY,
    S3_SECRET_KEY: BUCKET_SECRET,
    S3_REGION: "us-east-1",
    SMTP_URL: `smtp://127.0.0.1:${p.mailSmtp}`,
    MAIL_FROM: "PPDB MBSS <ppdb@mbss.test>",
    NOTIFICATION_WORKER: "on",
    BOOTSTRAP_ADMIN_EMAIL: "",
  };
  const cms = {
    HOST: "127.0.0.1",
    PORT: String(p.cms),
    PUBLIC_URL: `http://localhost:${p.cms}`,
    NODE_ENV: "development",
    DATABASE_CLIENT: "postgres",
    DATABASE_HOST: "127.0.0.1",
    DATABASE_PORT: String(p.pg),
    DATABASE_NAME: "mbs_cms",
    DATABASE_USERNAME: "mbs_cms",
    DATABASE_PASSWORD: CMS_DB_PASSWORD,
    DATABASE_SSL: "false",
    PROFILE_REVALIDATE_URL: `http://localhost:${p.profile}/api/revalidate`,
    PROFILE_APEX: "localhost",
    REVALIDATE_SECRET: k.revalidate,
    CMS_READ_TOKEN: k.cmsReadToken,
    PREVIEW_SECRET: k.preview,
    PROFILE_DEV_PORT: String(p.profile),
    AWS_BUCKET: "",
    APP_KEYS: k.appKeys,
    API_TOKEN_SALT: k.cmsSalt,
    ADMIN_JWT_SECRET: k.cmsSalt,
    TRANSFER_TOKEN_SALT: k.cmsSalt,
    JWT_SECRET: k.cmsSalt,
    ENCRYPTION_KEY: k.cmsSalt,
    BOOT_LOCK_TIMEOUT: "30s",
  };
  const profile = {
    PROFILE_APEX: "localhost",
    CMS_URL: `http://localhost:${p.cms}`,
    API_BASE_URL: `http://localhost:${p.api}`,
    REVALIDATE_SECRET: k.revalidate,
    CMS_READ_TOKEN: k.cmsReadToken,
    PREVIEW_SECRET: k.preview,
    CMS_HOST: `localhost:${p.cms}`,
    PROFILE_CACHE_DIR: path.join(s.scratch, "profile-cache"),
    MEDIA_BASE_URL: "",
  };
  return {
    api: {
      label: "api",
      dir: "apps/api",
      env: api,
      cmd: ["node", "src/server.ts"],
      port: p.api,
      serves: "api /health",
      ready: apiReady,
    },
    cms: {
      label: "cms",
      dir: "apps/cms",
      env: cms,
      cmd: ["pnpm", "exec", "strapi", "develop"],
      port: p.cms,
      serves: "cms serves 4 published sites",
      ready: cmsReady,
    },
    profile: {
      label: "profile",
      dir: "apps/profile",
      env: profile,
      cmd: ["pnpm", "exec", "next", "dev", "--port", String(p.profile)],
      port: p.profile,
      serves: `profile serves smp.localhost:${p.profile}`,
      ready: profileReady,
    },
    admission: {
      label: "parent app",
      dir: "apps/admission",
      env: viteEnv,
      cmd: vite(p.admission),
      port: p.admission,
      serves: `parent app serves localhost:${p.admission} and reaches its API host`,
      ready: () => appReady(p.admission),
    },
    admin: {
      label: "committee app",
      dir: "apps/admin",
      env: viteEnv,
      cmd: vite(p.admin),
      port: p.admin,
      serves: `committee app serves localhost:${p.admin} and reaches its API host`,
      ready: () => appReady(p.admin),
    },
  };
}

const readState = (id) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, id, "state.json"), "utf8"));
  } catch {
    return undefined;
  }
};

// Without an id: the newest run that is still up and was started from this
// checkout. ROOT is shared by every checkout on the machine, so without the
// checkout match a bare `down` would stop another agent's stack. A stopped run
// keeps its folder but not its state. Run ids sort by start time.
function load(id) {
  if (!id) {
    const runs = fs.existsSync(ROOT) ? fs.readdirSync(ROOT).toSorted().toReversed() : [];
    id = runs.find((run) => readState(run)?.repo === REPO);
    if (!id) die(`no running stack from ${REPO} under ${ROOT}; pass its run id`);
  }
  state = readState(id) ?? die(`no state for run ${id} under ${ROOT}`);
  services = buildServices(state);
}

const gitRev = () => exec("git", ["-C", REPO, "rev-parse", "--short", "HEAD"]).stdout.trim();
const gitStatus = () => exec("git", ["-C", REPO, "status", "--porcelain"]).stdout;

// Waits until check() is true, up to secs seconds. Logs which check timed out.
async function waitFor(secs, what, check) {
  const start = Date.now();
  const passes = () =>
    Promise.resolve()
      .then(check)
      .catch(() => false);
  while (!(await passes())) {
    if (Date.now() - start >= secs * 1000) {
      log(`timed out after ${secs}s waiting for ${what}`);
      return false;
    }
    await sleep(2000);
  }
  log(`${what} ready after ${Math.round((Date.now() - start) / 1000)}s`);
  return true;
}

// --- checks shared by up and doctor ------------------------------------------

// Over TCP on purpose: during init scripts Postgres listens on the socket only,
// so pg_isready can pass before mbs_cms exists.
function psql(sql) {
  return exec("docker", [
    "exec",
    "-e",
    `PGPASSWORD=${CMS_DB_PASSWORD}`,
    state.containers.pg,
    "psql",
    "-h",
    "127.0.0.1",
    "-U",
    "mbs_cms",
    "-d",
    "mbs_cms",
    "-tAc",
    sql,
  ]).stdout?.trim();
}
const pgReady = () => psql("select 1") === "1";
const apiReady = async () => {
  const response = await get(`http://127.0.0.1:${state.ports.api}/health`);
  return ok(response) && response.body.includes('"ok"');
};
// 200 with all four seeded Site rows proves the seed and the read token ran.
const cmsReady = async () => {
  const response = await get(`http://127.0.0.1:${state.ports.cms}/api/site-list`, {
    headers: { authorization: `Bearer ${state.secrets.cmsReadToken}` },
  });
  return ok(response) && JSON.parse(response.body).data.length === 4;
};
const mailReady = async () => ok(await get(`http://127.0.0.1:${state.ports.mailWeb}/readyz`));
const bucketReady = async () => {
  const response = await get(`http://127.0.0.1:${state.ports.bucket}/`, { timeout: 5000 });
  return response.status > 0;
};
const bucketClosed = async () => {
  const response = await get(`http://127.0.0.1:${state.ports.bucket}/${BUCKET_NAME}/`);
  return response.status === 403;
};
const bucketMade = () => {
  const result = exec("node", ["scripts/ensure-bucket.ts", "--check"], {
    cwd: path.join(REPO, "apps/api"),
    env: { ...process.env, ...services.api.env },
  });
  return result.status === 0;
};
const profileReady = async () => {
  const port = state.ports.profile;
  const response = await get(`http://127.0.0.1:${port}/`, {
    headers: { host: `smp.localhost:${port}` },
    timeout: 120_000,
  });
  return ok(response) && response.body.includes("SMP Islam Terpadu Madina");
};
// The session call goes through Vite's proxy to the API, which answers 404 for
// a host it does not know. So a 200 also proves the app's own host reached it.
const appReady = async (port) => {
  const page = await get(`http://localhost:${port}/`);
  return (
    ok(page) &&
    page.body.includes('id="root"') &&
    ok(await get(`http://localhost:${port}/api/auth/get-session`))
  );
};

async function startMail() {
  const { ports: p, containers: c } = state;
  must("docker", [
    "run",
    "--rm",
    "-d",
    "--name",
    c.mail,
    "-p",
    `127.0.0.1:${p.mailSmtp}:1025`,
    "-p",
    `127.0.0.1:${p.mailWeb}:8025`,
    MAILPIT_IMAGE,
  ]);
  if (!(await waitFor(30, "mailpit", mailReady))) {
    die(`mailpit not ready; see docker logs ${c.mail}`);
  }
}

// SeaweedFS's defaults reserve 30 GB volumes, which once filled a disk.
// 64 MB volumes, as many as fit, and it stops writing before the disk is full.
async function startBucket() {
  const { ports: p, containers: c } = state;
  must("docker", [
    "run",
    "--rm",
    "-d",
    "--name",
    c.bucket,
    "-e",
    `AWS_ACCESS_KEY_ID=${BUCKET_KEY}`,
    "-e",
    `AWS_SECRET_ACCESS_KEY=${BUCKET_SECRET}`,
    "-p",
    `127.0.0.1:${p.bucket}:8333`,
    BUCKET_IMAGE,
    "server",
    "-s3",
    "-dir=/data",
    "-ip=0.0.0.0",
    "-master.volumeSizeLimitMB=64",
    "-volume.max=0",
    "-volume.minFreeSpace=256MiB",
  ]);
  if (!(await waitFor(90, "bucket", bucketReady))) {
    die(`bucket not ready; see docker logs ${c.bucket}`);
  }
  const setup = execLogged("node", ["scripts/ensure-bucket.ts"], {
    cwd: path.join(REPO, "apps/api"),
    env: services.api.env,
    name: "bucket",
    append: true,
  });
  if (setup !== 0) die(`bucket setup failed; see ${state.logs}/bucket.log`);
  if (!(await waitFor(30, `bucket ${BUCKET_NAME}`, bucketMade))) {
    die(`bucket ${BUCKET_NAME} missing`);
  }
  if (!(await bucketClosed())) die("the bucket answers an unsigned list; it must refuse one");
}

// --- commands ----------------------------------------------------------------

const envPort = (name, fallback) => Number(process.env[name] ?? fallback);
const two = (n) => String(n).padStart(2, "0");
const hex = (bytes) => randomBytes(bytes).toString("hex");

async function up() {
  if (exec("docker", ["--version"]).error) die("docker is not installed");
  const ports = {
    pg: envPort("PG_PORT", 55432),
    api: envPort("API_PORT", 3101),
    cms: envPort("CMS_PORT", 1437),
    profile: envPort("PROFILE_PORT", 3102),
    // 5173 is the dev port, unlike the others: the profile's "Mulai
    // Pendaftaran" link is fixed to it on localhost. 5174 goes with it.
    admission: envPort("ADMISSION_PORT", 5173),
    admin: envPort("ADMIN_PORT", 5174),
    mailSmtp: envPort("MAIL_SMTP_PORT", 51125),
    mailWeb: envPort("MAIL_WEB_PORT", 58125),
    bucket: envPort("BUCKET_PORT", 59000),
  };
  for (const port of Object.values(ports)) {
    if (await portBusy(port)) {
      die(
        `port ${port} is already in use; set PG_PORT/API_PORT/CMS_PORT/PROFILE_PORT/ADMISSION_PORT/ADMIN_PORT/MAIL_SMTP_PORT/MAIL_WEB_PORT/BUCKET_PORT or stop the other stack`,
      );
    }
  }
  const held = heldInCheckout();
  if (held.length > 0) {
    die(
      `a next or strapi process already runs in this checkout (pids: ${held.join(" ")}); stop it or use another worktree`,
    );
  }

  const now = new Date();
  const id =
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}-${process.pid}`;
  const dir = path.join(ROOT, id);
  state = {
    run: id,
    repo: REPO,
    gitRev: gitRev(),
    scratch: path.join(dir, "scratch"),
    evidence: path.join(dir, "evidence"),
    logs: path.join(dir, "evidence", "logs"),
    containers: {
      pg: `mbs-verify-pg-${id}`,
      mail: `mbs-verify-mail-${id}`,
      bucket: `mbs-verify-bucket-${id}`,
    },
    ports,
    secrets: {
      auth: hex(32),
      revalidate: hex(24),
      cmsReadToken: hex(32),
      preview: hex(32),
      appKeys: `${hex(16)},${hex(16)}`,
      cmsSalt: hex(16),
    },
  };
  services = buildServices(state);
  fs.mkdirSync(path.join(state.scratch, "profile-cache"), { recursive: true });
  fs.mkdirSync(state.logs, { recursive: true });
  fs.writeFileSync(path.join(state.scratch, "git-status.before"), gitStatus());
  fs.writeFileSync(path.join(dir, "state.json"), `${JSON.stringify(state, null, 2)}\n`);

  // From here on, any way `up` ends before ready (a failed step, Ctrl-C, a
  // timeout's SIGTERM) tears down what it started. Logs stay.
  const teardown = () => {
    try {
      down(id);
    } catch (error) {
      log(`teardown: ${error.message}`);
    }
  };
  const interrupted = () => {
    teardown();
    process.exit(130);
  };
  process.on("SIGINT", interrupted);
  process.on("SIGTERM", interrupted);
  log(`run ${id}, state in ${dir}`);

  try {
    const { ports: p, containers: c, logs } = state;
    // A Windows checkout may hold the script with CRLF endings, which bash in
    // the container cannot run, so the container gets an LF copy.
    const source = path.join(REPO, "infra/postgres/init-cms-db.sh");
    const initScript = path.join(state.scratch, "init-cms-db.sh");
    fs.writeFileSync(initScript, fs.readFileSync(source, "utf8").replaceAll("\r\n", "\n"), {
      mode: fs.statSync(source).mode,
    });
    must("docker", [
      "run",
      "--rm",
      "-d",
      "--name",
      c.pg,
      "-e",
      "POSTGRES_USER=mbs",
      "-e",
      `POSTGRES_PASSWORD=${CORE_DB_PASSWORD}`,
      "-e",
      "POSTGRES_DB=mbs_core",
      "-e",
      `CMS_DB_PASSWORD=${CMS_DB_PASSWORD}`,
      "--mount",
      `type=bind,source=${initScript},target=/docker-entrypoint-initdb.d/init-cms-db.sh,readonly`,
      "-p",
      `127.0.0.1:${p.pg}:5432`,
      "postgres:18-alpine",
    ]);
    if (!(await waitFor(90, "postgres", pgReady))) {
      die(`postgres not ready; see docker logs ${c.pg}`);
    }
    await startMail();
    await startBucket();

    const migrate = execLogged("pnpm", ["exec", "drizzle-kit", "migrate"], {
      cwd: path.join(REPO, "packages/db"),
      env: services.api.env,
      name: "migrate",
    });
    if (migrate !== 0) die(`core migrations failed; see ${logs}/migrate.log`);

    startGroup("api");
    startGroup("cms");
    if (!(await waitFor(60, "api", apiReady))) die(`api not ready; see ${logs}/api.log`);
    startGroup("admission");
    startGroup("admin");
    for (const name of ["admission", "admin"]) {
      const { label, ready } = services[name];
      if (!(await waitFor(60, label, ready))) die(`${label} not ready; see ${logs}/${name}.log`);
    }
    // First boot runs every Strapi migration and seed, then builds the admin.
    if (!(await waitFor(300, "cms", cmsReady))) die(`cms not ready; see ${logs}/cms.log`);

    // Next 16.4 exits once when it detects an agent, to print an upgrade
    // notice, and lets the same command through if it is retried within five
    // minutes. So a first exit with that notice is retried once; any other
    // exit fails.
    const profileLog = path.join(logs, "profile.log");
    for (const attempt of [1, 2]) {
      startGroup("profile");
      const settled = async () => (await profileReady()) || !groupAlive("profile");
      if (!(await waitFor(240, "profile (or its exit)", settled))) {
        die(`profile not ready; see ${profileLog}`);
      }
      if (await profileReady()) break;
      const notice = fs
        .readFileSync(profileLog, "utf8")
        .includes("stopped to show the upgrade recommendation");
      if (!notice || attempt === 2) die(`profile exited; see ${profileLog}`);
      fs.copyFileSync(profileLog, path.join(logs, "profile.upgrade-notice.log"));
      log("next stopped for its upgrade notice (kept in profile.upgrade-notice.log); retrying");
    }
  } catch (error) {
    teardown();
    throw error;
  }
  process.off("SIGINT", interrupted);
  process.off("SIGTERM", interrupted);

  log(`ready. drive with: RUN=${id}`);
  log(`parent app    http://localhost:${state.ports.admission}`);
  log(`committee app http://localhost:${state.ports.admin}`);
  log(`profile       http://localhost:${state.ports.profile}`);
  console.log(id);
}

async function doctor(id) {
  load(id);
  let healthy = true;
  const check = async (label, fn) => {
    const pass = await Promise.resolve()
      .then(fn)
      .catch(() => false);
    console.log(`${pass ? "ok    " : "FAIL  "}${label}`);
    healthy &&= pass;
  };
  console.log(`run ${state.run}  commit ${state.gitRev} (checkout now at ${gitRev()})`);
  const names = Object.keys(services);
  for (const name of names) {
    const pid = readGroup(name)?.pid ?? "missing";
    await check(`${name} process group ${pid} alive`, () => groupAlive(name));
  }
  for (const name of names) {
    const { port, label } = services[name];
    await check(`port ${port} owned by this run's ${label}`, () => portOwned(name));
  }
  const { containers: c, ports: p } = state;
  await check(`postgres container ${c.pg} answers`, pgReady);
  await check(`mailpit ${c.mail} answers on ${p.mailWeb}`, mailReady);
  await check(`bucket server ${c.bucket} answers on ${p.bucket}`, bucketReady);
  await check(`bucket ${BUCKET_NAME} exists`, bucketMade);
  await check(`bucket ${BUCKET_NAME} refuses an unsigned list`, bucketClosed);
  await check("cms writes to the verify database (4 sites rows)", () => {
    return psql("select count(*) from sites") === "4";
  });
  for (const name of names) await check(services[name].serves, services[name].ready);
  if (!healthy) process.exit(1);
}

function admin(id) {
  load(id);
  const email = "verify@mbss.test";
  const password = "Verify-mbss-1";
  const status = execLogged(
    "pnpm",
    [
      "exec",
      "strapi",
      "admin:create-user",
      "--email",
      email,
      "--password",
      password,
      "--firstname",
      "Verify",
      "--lastname",
      "Agent",
    ],
    { cwd: path.join(REPO, "apps/cms"), env: services.cms.env, name: "admin-create" },
  );
  const logFile = path.join(state.logs, "admin-create.log");
  if (status !== 0 && !/already exists/i.test(fs.readFileSync(logFile, "utf8"))) {
    die(`admin create failed; see ${logFile}`);
  }
  console.log(`CMS_ADMIN_URL=http://localhost:${state.ports.cms}/admin`);
  console.log(`CMS_ADMIN_EMAIL=${email}`);
  console.log(`CMS_ADMIN_PASSWORD=${password}`);
}

async function apiOn(id) {
  load(id);
  if (groupAlive("api")) die("the api is already running");
  startGroup("api");
  if (!(await waitFor(60, "api", apiReady))) die(`api not ready; see ${state.logs}/api.log`);
}

function containerOff(id, which) {
  load(id);
  must("docker", ["stop", state.containers[which]]);
  log(`stopped ${state.containers[which]}`);
}

async function containerOn(id, which, label, start) {
  load(id);
  if (exec("docker", ["inspect", state.containers[which]]).status === 0) {
    die(`${label} is already running`);
  }
  await start();
}

function sim(args) {
  const id = args[0] !== undefined && args[0] !== "--" ? args.shift() : undefined;
  if (args[0] === "--") args.shift();
  load(id);
  const result = exec("node", ["apps/api/scripts/ppdb-sim.ts", ...args], {
    cwd: REPO,
    env: { ...process.env, ...services.api.env },
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

// POSIX shells get `export K='v'`. PowerShell gets `$K = $env:K = 'v'`, so
// both `$K` in a command line and child processes see it.
function printEnv(args) {
  const at = args.indexOf("--shell");
  const shell = at === -1 ? undefined : args.splice(at, 2)[1];
  load(args[0]);
  const { ports: p } = state;
  const vars = {
    RUN: state.run,
    EVIDENCE: state.evidence,
    CONTAINER: state.containers.pg,
    API_URL: `http://localhost:${p.api}`,
    CMS_URL: `http://localhost:${p.cms}`,
    PROFILE_PORT: String(p.profile),
    BUCKET_URL: `http://127.0.0.1:${p.bucket}`,
    BUCKET_NAME,
    BUCKET_KEY,
    BUCKET_SECRET,
    MAIL_URL: `http://localhost:${p.mailWeb}`,
    MAIL_SMTP: `smtp://127.0.0.1:${p.mailSmtp}`,
    ADMISSION_URL: `http://localhost:${p.admission}`,
    ADMIN_URL: `http://localhost:${p.admin}`,
    FAMILY_HOST: `localhost:${p.admission}`,
    STAFF_HOST: `localhost:${p.admin}`,
    APEX_URL: `http://localhost:${p.profile}`,
    SMP_URL: `http://smp.localhost:${p.profile}`,
    SMK_URL: `http://smk.localhost:${p.profile}`,
    SMA_URL: `http://sma.localhost:${p.profile}`,
    REVALIDATE_SECRET: state.secrets.revalidate,
    CMS_READ_TOKEN: state.secrets.cmsReadToken,
    PREVIEW_SECRET: state.secrets.preview,
  };
  // Git Bash on Windows sets MSYSTEM and wants POSIX lines.
  const powershell = shell ? shell === "powershell" : WIN && !process.env.MSYSTEM;
  for (const [key, value] of Object.entries(vars)) {
    console.log(
      powershell
        ? `$${key} = $env:${key} = '${value.replaceAll("'", "''")}'`
        : `export ${key}='${value.replaceAll("'", "'\\''")}'`,
    );
  }
}

function down(id) {
  load(id);
  for (const name of Object.keys(services).toReversed()) stopGroup(name);
  for (const container of Object.values(state.containers)) {
    if (exec("docker", ["stop", container]).status === 0) log(`stopped ${container}`);
  }

  // A run must not leave tracked files changed. Report it; reverting is the
  // caller's call, since the user may have been editing at the same time.
  const after = gitStatus();
  fs.writeFileSync(path.join(state.evidence, "git-status.after"), after);
  const before = fs.readFileSync(path.join(state.scratch, "git-status.before"), "utf8");
  if (before !== after) {
    const [was, is] = [before, after].map((text) => new Set(text.split("\n").filter(Boolean)));
    log("WARNING: git status changed during the run:");
    for (const line of was) if (!is.has(line)) console.error(`< ${line}`);
    for (const line of is) if (!was.has(line)) console.error(`> ${line}`);
  }
  fs.rmSync(state.scratch, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, state.run, "state.json"), { force: true });
  log(`evidence kept in ${state.evidence}`);
}

const [name, ...args] = process.argv.slice(2);
const commands = {
  up: () => up(),
  doctor: () => doctor(args[0]),
  admin: () => admin(args[0]),
  env: () => printEnv(args),
  "api-off": () => {
    load(args[0]);
    stopGroup("api");
  },
  "api-on": () => apiOn(args[0]),
  "mail-off": () => containerOff(args[0], "mail"),
  "mail-on": () => containerOn(args[0], "mail", "mailpit", startMail),
  "bucket-off": () => containerOff(args[0], "bucket"),
  "bucket-on": () => containerOn(args[0], "bucket", "the bucket", startBucket),
  sim: () => sim(args),
  down: () => down(args[0]),
};
if (!Object.hasOwn(commands, name ?? "")) {
  console.error(USAGE);
  process.exit(2);
}
try {
  await commands[name]();
} catch (error) {
  console.error(`stack: ${error instanceof Die ? error.message : error.stack}`);
  process.exit(1);
}
