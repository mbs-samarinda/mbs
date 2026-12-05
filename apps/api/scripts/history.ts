import { parseArgs } from "node:util";

import { createDatabase } from "@mbs/db";

import { exportHistory, findApplications } from "../src/modules/history/export.ts";

const USAGE = "usage: history export <registration-number> [--cycle <cycle-id>] > history.json";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { cycle: { type: "string" } },
});
const [command, typed] = positionals;
if (command !== "export" || !typed || positionals.length !== 2) fail(USAGE);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) fail("DATABASE_URL is not set.");
const db = createDatabase(databaseUrl);

try {
  const found = await findApplications(db, typed);
  const matches = values.cycle ? found.filter((match) => match.cycleId === values.cycle) : found;
  // The input is not echoed: a NIK typed in the wrong place would land in a terminal log.
  if (found.length === 0) fail("No application has that registration number.");
  if (matches.length === 0) {
    fail(
      [
        `${found[0]!.registrationNumber} is not in that cycle. It is in:`,
        ...found.map((match) => `  --cycle ${match.cycleId}   ${match.cycleName}`),
      ].join("\n"),
    );
  }
  if (matches.length > 1) {
    fail(
      [
        `${matches[0]!.registrationNumber} exists in ${matches.length} cycles. Pick one with --cycle:`,
        ...matches.map((match) => `  --cycle ${match.cycleId}   ${match.cycleName}`),
      ].join("\n"),
    );
  }
  const history = await exportHistory(db, matches[0]!);
  process.stdout.write(`${JSON.stringify(history, null, 2)}\n`);
  const events = history.tables.application_events;
  console.error(
    `Exported ${history.registrationNumber} (${history.cycle.name}): ${events.length} events, last ${events.at(-1)?.toStage ?? "none"}.`,
  );
} finally {
  await db.$client.end();
}
