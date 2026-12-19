---
name: verify-mbss
description: Launch an isolated MBSS stack (throwaway Postgres, Mailpit, API, Strapi CMS, Next.js profile site, the parent and committee Vite apps) and drive it in headless Chromium to prove a change works the way a visitor or editor sees it. Use after changing the profile site, the CMS, the parent or committee app, the API (sign-in, admission, email), or the public admission endpoint, or whenever asked to verify, screenshot, or demo MBSS behavior.
---

# Verify MBSS

MBSS has three things a user touches. The main one is the **profile site** (`apps/profile`). It is a single Next.js app that serves four sites by hostname: the umbrella at the apex and the SMP, SMK and SMA schools on subdomains. Its content comes from **Strapi** (`apps/cms`), where editors write and publish. Admission dates come from the **API** (`apps/api`). The other two are Vite apps in front of the API: the **parent app** (`apps/admission`), where families sign in by email code or Google, and the **committee app** (`apps/admin`), where staff sign in with Google. The parent app also holds the registration form, each child's status page, and the status lookup that needs no account. The committee app holds the committee's own screens behind its sign-in. Receipts and documents go from the browser straight to a private **bucket**, never through the API.

Two helpers live next to this file. Both are plain Node scripts that run the same on Linux, macOS and Windows (PowerShell). Run both from the repo root:

- `stack.mjs` starts, checks and stops the stack.
- `drive.mjs` clicks through pages in a headless browser and saves what it sees.

`node .claude/skills/verify-mbss/stack.mjs bucket-off` and `bucket-on` stop and start the bucket, to see an upload fail and then work. `node .claude/skills/verify-mbss/stack.mjs env` prints `BUCKET_URL`, `BUCKET_NAME`, `BUCKET_KEY` and `BUCKET_SECRET` for reading objects directly.

The feature map in [`features/`](features/README.md) says how to drive each user-facing feature. Read the index first, then the feature's own file.

## Launch

```bash
S=.claude/skills/verify-mbss
node $S/stack.mjs up          # prints the run id on its last line once everything is ready
eval "$(node $S/stack.mjs env)"  # sets RUN, EVIDENCE, SMP_URL, CMS_URL, ... in this shell
```

In PowerShell, set `$S = ".claude/skills/verify-mbss"` and load the variables with `node $S/stack.mjs env | Out-String | Invoke-Expression`. That sets each one both as `$SMP_URL` and as `$env:SMP_URL`, so the commands below work as written. Pass `--shell posix` or `--shell powershell` to `env` to choose the format; it defaults to PowerShell on Windows outside Git Bash.

`up` builds everything from empty. It starts Postgres 18 in a `--rm` container named `mbs-verify-pg-<run>`, starts Mailpit (`axllent/mailpit`, also `--rm`, named `mbs-verify-mail-<run>`) to catch every email, starts the bucket (SeaweedFS's S3 gateway, `--rm`, named `mbs-verify-bucket-<run>`) and makes `mbss-ppdb` with a CORS rule for the two app origins, runs the core migrations, and starts the API with its notification worker on and pointed at that Mailpit. Strapi then boots against its own `mbs_cms` database, runs its migrations and seeds all four sites, and sets up the profile's read token. Send it on REST reads, as the profile does: `-H "authorization: Bearer $CMS_READ_TOKEN"` (`node .claude/skills/verify-mbss/stack.mjs env` sets it). Without it the CMS answers 403, even for published rows. Two Vite servers serve the parent and committee apps and send `/api` to the API. Last comes `next dev` for the profile. It only prints the run id after each layer passes a real check: the API's `/health` says ok, each Vite app serves its page and reaches its own sign-in through the proxy, the CMS serves 4 published sites, and `smp.localhost` renders "SMP Islam Terpadu Madina". A fresh run takes about 1–2 minutes. If `up` fails, it tears down what it started and names the log to read.

Ports: Postgres `55432`, API `3101`, CMS `1437`, profile `3102`, parent app `5173`, committee app `5174`, Mailpit SMTP `51125` and web `58125`. All but the two apps' are deliberately not the dev ports (5432, 3001, 1337, 3002, 1025, 8025), so a running `pnpm dev` is left alone. The parent app has to be on 5173, because the profile's "Mulai Pendaftaran" link is fixed to it on localhost. Override them with `PG_PORT`, `API_PORT`, `CMS_PORT`, `PROFILE_PORT`, `ADMISSION_PORT`, `ADMIN_PORT`, `MAIL_SMTP_PORT` and `MAIL_WEB_PORT`. The API's app URLs follow the last two overrides, but that profile link does not.

The API picks its auth instance from the `Host` header. Send `Host: $FAMILY_HOST` for the parent app's routes and email codes, and `Host: $STAFF_HOST` for the committee app's. Any other host, `localhost:3101` included, gets no `/api/auth/*` routes and no session. Run the simulator through the stack, `node .claude/skills/verify-mbss/stack.mjs sim -- <args>`, so it uses the run's database and auth key. `node .claude/skills/verify-mbss/stack.mjs sim -- cycle open|upcoming|closed|none` sets up the admission cycle families see, whatever was there before; `--off smk` leaves a school out and `--fee 0` sets the fee. `node .claude/skills/verify-mbss/stack.mjs sim -- apply SMP-0001 <COMMAND>` moves one application on. `node .claude/skills/verify-mbss/stack.mjs sim -- --staff-session <email>` prints a staff `host:` and `cookie:` pair for `curl` or a browser. Read sent email from Mailpit's API at `$MAIL_URL/api/v1/messages`, or open `$MAIL_URL` in Chromium. `stack.mjs` sets every key the apps need, with fresh secrets for each run, so the user's values never decide where a run points. The apps still load their own `apps/*/.env` files, which fill in any key `stack.mjs` leaves unset, such as `DATABASE_SCHEMA` or `AWS_ENDPOINT`. If a run behaves differently from a fresh clone, check those files first.

Site URLs (`*.localhost` resolves to 127.0.0.1 in Chromium):

| Site | URL |
| --- | --- |
| Umbrella (apex) | `http://localhost:3102` |
| SMP / SMK / SMA | `http://smp.localhost:3102`, `smk.`, `sma.` |
| Parent app | `http://localhost:5173` (`$ADMISSION_URL`) |
| Committee app | `http://localhost:5174` (`$ADMIN_URL`) |
| Strapi admin | `http://localhost:1437/admin` |
| API | `http://localhost:3101` |

With curl, send the host header instead: `curl -H "Host: smp.localhost:3102" http://127.0.0.1:3102/`.

To log in to Strapi, run `node $S/stack.mjs admin` once per run. It creates `verify@mbss.test` with the password `Verify-mbss-1` and prints both.

**One stack per checkout.** `next dev` holds a lock in `apps/profile/.next/dev`, and Strapi writes into `apps/cms/.strapi`, `dist` and `public/uploads`. So `up` refuses to start if any `next` or `strapi` process already runs in this checkout, including the user's own `pnpm dev`. Do not stop the user's process to get around this. Ask them, or run the skill from a separate git worktree that has had its own `pnpm install`.

## Doctor

```bash
node $S/stack.mjs doctor      # read-only; exits 1 if any line says FAIL
```

It checks that each process group is alive, and that each port is owned by this run's process, not someone else's. It checks that the Postgres container and Mailpit answer and that Strapi wrote its 4 `sites` rows into the verify database, not into a dev database. It also checks the API, the CMS and the profile from outside. Its first line shows the commit the run started from next to the current one. If they differ, the stack is running old code for anything that does not hot-reload. Run doctor before driving, and again whenever something looks off.

## Drive

```bash
node $S/drive.mjs --out "$EVIDENCE/<feature-id>" [--state <file>] [--mobile | --width <px>] [--dark] [--mail <url>] [--video <dir>] <step>...
```

| Step | Does |
| --- | --- |
| `goto:<url>` | open a page, log the HTTP status; a 5xx fails the step |
| `click:<role>:<name>` | click the first element with that ARIA role and exact accessible name |
| `tryclick:<role>:<name>` | the same, but skip it if it does not show within 5 s (popups that come only sometimes) |
| `fill:<role>:<name>=<value>` | type into a textbox or searchbox |
| `code:<role>:<name>=<address>` | type the newest sign-in code Mailpit holds for that address; needs `--mail <url>` |
| `upload:<role>:<name>=<path>` | give a file to the input that button opens |
| `select:<role>:<name>=<label>` | choose an option of a native select |
| `press:<key>` | press a key |
| `offline:on` / `offline:off` | cut the network and bring it back |
| `slow4g:on` / `slow4g:off` | throttle to a phone on a bad signal; turn it on after the page has loaded |
| `abort:<substring>` | let the next matching request reach the server and drop only its answer, once |
| `wait:<ms>` | sit still, for a sampler or an expiry |
| `see:<role>:<name>` | wait up to 30 s for that element |
| `text:<text>` | wait up to 30 s for that text anywhere |
| `shot:<label>` | save `<label>.png` (full page), `<label>.aria.txt` (accessibility tree) and `<label>.url` |
| `errors` | on the profile, ask `next dev` for the open page's errors through its MCP endpoint (`/_next/mcp`, tool `get_errors`); log each with its source file and line, and fail if there are any. On a Vite app, fail on Vite's error overlay and on anything the page threw or sent to `console.error` since the last `goto`. A failed request is logged but does not fail it, because a 400 for a wrong code is correct |

Steps run in order. On the first failure it saves `fail-<n>.png` and exits 1. Everything goes into `<out>/drive.log`, including every `console.error`, page error, HTTP 4xx/5xx and request that got no answer at all (`failed net::...`). `--state` keeps cookies and local storage between calls, which a Strapi login needs. `--mobile` uses a Pixel 7 viewport. `--width 375` sets a plain viewport that wide, and `--dark` asks the page for dark mode.

Example: does the SMP home page render, and does its Profil link work?

```bash
node $S/drive.mjs --out "$EVIDENCE/school-pages" \
  goto:$SMP_URL/ shot:home click:link:Profil "see:heading:Profil SMP Islam Terpadu Madina" shot:profil
```

Find handles in a `shot`'s `.aria.txt` instead of guessing. Use roles and names, never CSS classes or coordinates. Playwright is the global install, found through the `playwright` command on `PATH` (`playwright.cmd` on Windows). It prefers the newest full Chromium in Playwright's browser cache (`~/.cache/ms-playwright` on Linux, `~/Library/Caches/ms-playwright` on macOS, `%LOCALAPPDATA%\ms-playwright` on Windows, or `PLAYWRIGHT_BROWSERS_PATH`) and otherwise lets Playwright pick its own. Set `PLAYWRIGHT_MODULE` to the `index.mjs` of another `playwright` package to use that one.

## Evidence

Evidence goes to `/tmp/mbs-verify/<run>/evidence/` (on Windows, `%TEMP%\mbs-verify\<run>\evidence\`). Set `MBS_VERIFY_ROOT` to use a different parent folder; `/tmp` is cleared on reboot. It holds:

- `logs/` holds each app's full log, the migration log and `admin-create.log`. If Next stopped once for its upgrade notice, that log is kept as `profile.upgrade-notice.log`.
- `<feature-id>/` holds the `drive.mjs` output for each journey.
- `git-status.after` records the tree as `down` left it.

Proof standards:

- Drive the real user path: links and buttons on the page, and the Strapi admin for content changes. Never use Strapi's REST API to make a change you are proving. Read-only REST or SQL is fine as a second view of the stored result.
- Capture the action and the state it led to, a `shot` before and after, not just the final screen.
- Check side effects too. A publish should show `POST /api/revalidate 200` in `logs/profile.log`, and the published row should be visible through `$CMS_URL/api/<plural>`.
- Read `drive.log` for `console.error` and `pageerror`. A page that looks right but logs React errors is a finding, not a pass.
- End each journey with an `errors` step. On the profile it sees what `next dev` saw, with the source line, and it only works while the page is open, so it must be a step, not a later call.
- Fixture rows inserted with SQL (for example, an admission cycle) are setup, never proof of the feature that would create them. Say which you did.
- Mocks are never used. Every layer is the real app, and only Google sign-in and Midtrans are out of reach.

## Cleanup

```bash
node $S/stack.mjs down        # or: node $S/stack.mjs down <run>
```

`down` kills only the process groups this run started, using the ids it saved at launch. On Windows, which has no process groups, it kills each saved process's tree with `taskkill /T`, and only if that process's start time still matches. It stops only this run's `mbs-verify-pg-<run>`, `mbs-verify-mail-<run>` and `mbs-verify-bucket-<run>`; `--rm` removes each container and its data. It then deletes the run's scratch folder. Never kill by process name, and never touch `mbs-postgres`, its `postgres-data` volume or any other container. This machine runs other projects' containers, some of them production.

`down` compares `git status` with how it looked at launch and prints a warning if anything changed. Report that warning; do not revert files yourself. If the change is `next dev` rewriting `apps/profile/AGENTS.md`, the installed Next has a new agent block: commit it rather than reverting it. The evidence folder survives `down`. Check it is still there before reporting.

## Helpers

- `node .claude/skills/verify-mbss/stack.mjs up | doctor [run] | admin [run] | env [run] | api-off [run] | api-on [run] | mail-off [run] | mail-on [run] | sim [run] -- <args> | down [run]`. `api-off` and `api-on` stop and restart only the API, for pages that must handle it being unreachable. `mail-off` and `mail-on` do the same for Mailpit, to watch the outbox retry. Mailpit keeps nothing across a restart. Without `[run]`, it uses the newest run still up that this checkout started; other agents' runs need their id, and you should never stop one. Run `stack.mjs` with no arguments for usage.
- `drive.mjs --out <dir> <step>...`, as shown above. Run it with no arguments for usage.
