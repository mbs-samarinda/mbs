import type { PartStates, ReregistrationPart } from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { and, inArray, sql } from "drizzle-orm";

import { PART_MOVES, partStates, type PartFacts } from "../application/stages.ts";

type Reader = Database | Transaction;

const { applicationEvents, applications, schoolAdmissionSettings } = schema;

const PART_COMMANDS = PART_MOVES.map((move) => move.command);

/**
 * The fee owed: the copy made at publish, or the school's current fee when it
 * had none then, so a fee set late still reaches the family.
 */
export const reregistrationFee = sql<number | null>`coalesce(
  ${applications.reregistrationFee},
  (
    select ${schoolAdmissionSettings.reregistrationFee} from ${schoolAdmissionSettings}
    where ${schoolAdmissionSettings.admissionCycleId} = ${applications.admissionCycleId}
      and ${schoolAdmissionSettings.schoolId} = ${applications.schoolId}
  )
)`;

/** Every part of every application asked for, in two queries however many there are. */
export async function listPartStates(
  db: Reader,
  applicationIds: readonly string[],
): Promise<Map<string, PartStates>> {
  if (applicationIds.length === 0) return new Map();
  const ids = [...applicationIds];
  const [moves, rows] = await Promise.all([
    db
      .select({
        applicationId: applicationEvents.applicationId,
        command: applicationEvents.command,
      })
      .from(applicationEvents)
      .where(
        and(
          inArray(applicationEvents.applicationId, ids),
          inArray(applicationEvents.command, PART_COMMANDS),
        ),
      )
      .orderBy(applicationEvents.applicationId, applicationEvents.seq),
    db
      .select({
        id: applications.id,
        fee: reregistrationFee,
        // Only required ones: a family with nothing it must send could otherwise
        // send nothing, and leave the committee a check with no file to check.
        documentsAsked: sql<number>`(
          select count(*)::int from ${schema.applicationDocumentRequirements} r
          where r.application_id = ${applications.id} and r.stage = 'REREGISTRATION' and r.required
        )`,
        hasAgreement: sql<boolean>`exists (
          select 1 from ${schema.schoolAgreementVersions} v
          where v.school_id = ${applications.schoolId}
        )`,
      })
      .from(applications)
      .where(inArray(applications.id, ids)),
  ]);

  const newest = new Map<string, PartFacts["newest"]>();
  for (const { applicationId, command } of moves) {
    const part: ReregistrationPart = PART_MOVES.find((move) => move.command === command)!.name;
    newest.set(applicationId, { ...newest.get(applicationId), [part]: command });
  }
  return new Map(
    rows.map((row) => [
      row.id,
      partStates({
        newest: newest.get(row.id) ?? {},
        fee: row.fee,
        documentsAsked: row.documentsAsked,
        hasAgreement: row.hasAgreement,
      }),
    ]),
  );
}

export async function loadPartStates(db: Reader, applicationId: string) {
  const states = await listPartStates(db, [applicationId]);
  const found = states.get(applicationId);
  if (!found) throw new Error(`No application ${applicationId}.`);
  return found;
}

export function newestPartStep(part: ReregistrationPart) {
  const commands = PART_MOVES.filter((move) => move.name === part).map((move) => move.command);
  const newest = (
    column: typeof applicationEvents.command | typeof applicationEvents.createdAt,
  ) => sql`(
    select ${column} from ${applicationEvents}
    where ${applicationEvents.applicationId} = ${applications.id}
      and ${inArray(applicationEvents.command, commands)}
    order by ${applicationEvents.seq} desc
    limit 1
  )`;
  return {
    command: newest(applicationEvents.command).mapWith(applicationEvents.command),
    at: newest(applicationEvents.createdAt).mapWith(applicationEvents.createdAt),
  };
}
