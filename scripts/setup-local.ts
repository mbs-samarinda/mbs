// Takes a fresh clone to a running local stack on macOS, Linux or Windows:
// node scripts/setup-local.ts (or pnpm setup:local)
//
// Safe to rerun. It never overwrites a value already in an app's .env; it only
// fills keys that are present and empty, with the local values below.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));

const secret = () => randomBytes(32).toString("hex");

const readEnv = (file: string) =>
  existsSync(file)
    ? Object.fromEntries(
        readFileSync(file, "utf8")
          .split(/\r?\n/)
          .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
          .filter((match) => match !== null)
          .map(([, key, value]) => [key, value]),
      )
    : {};

// The CMS and the profile must share this one; keep whichever already exists.
const revalidateSecret =
  readEnv("apps/cms/.env").REVALIDATE_SECRET ||
  readEnv("apps/profile/.env").REVALIDATE_SECRET ||
  secret();

// Local-only values. DATABASE_URL matches docker-compose.yml.
const localValues: Record<string, Record<string, string>> = {
  "apps/api": {
    DATABASE_URL: "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core",
    BETTER_AUTH_SECRET: secret(),
    // Placeholders let the API start. Google sign-in needs a real client.
    GOOGLE_CLIENT_ID: "local-placeholder",
    GOOGLE_CLIENT_SECRET: "local-placeholder",
  },
  "apps/cms": {
    REVALIDATE_SECRET: revalidateSecret,
    APP_KEYS: `${secret()},${secret()}`,
    API_TOKEN_SALT: secret(),
    ADMIN_JWT_SECRET: secret(),
    TRANSFER_TOKEN_SALT: secret(),
    JWT_SECRET: secret(),
    ENCRYPTION_KEY: secret(),
  },
  "apps/profile": { REVALIDATE_SECRET: revalidateSecret },
};

const run = (command: string, args: string[], env?: Record<string, string>) => {
  console.log(`\n> ${command} ${args.join(" ")}`);
  // Windows runs pnpm through its .cmd shim, which only a shell can start.
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    console.error(`\nsetup: "${command} ${args.join(" ")}" failed; fix it and rerun.`);
    process.exit(result.status ?? 1);
  }
};

run("pnpm", ["install"]);

for (const [app, values] of Object.entries(localValues)) {
  const file = `${app}/.env`;
  if (!existsSync(file)) copyFileSync(`${app}/.env.example`, file);
  const filled: string[] = [];
  const lines = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => {
      const key = line.match(/^([A-Z0-9_]+)=$/)?.[1];
      if (key === undefined || values[key] === undefined) return line;
      filled.push(key);
      return `${key}=${values[key]}`;
    });
  writeFileSync(file, lines.join("\n"));
  console.log(`${file}: ${filled.length ? `filled ${filled.join(", ")}` : "already complete"}`);
}

run("docker", ["compose", "up", "--detach", "--wait"]);
run("pnpm", ["db:migrate"], { DATABASE_URL: readEnv("apps/api/.env").DATABASE_URL ?? "" });
run("node", ["--env-file-if-exists=apps/api/.env", "apps/api/scripts/ensure-bucket.ts"]);

console.log(
  "\nsetup: done. Start one app with `pnpm --filter @mbs/api dev`, or all with `pnpm dev`.",
);
