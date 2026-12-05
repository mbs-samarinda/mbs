import type { PartStates, ReregistrationPart } from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { and, inArray, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { PART_MOVES, partStates, type PartFacts } from "../application/stages.ts";

type Reader = Database | Transaction;

const { applicationEvents, applications, schoolAdmissionSettings } = schema;

const PART_COMMANDS = PART_MOVES.map((move) => move.command);

/**
 * An application column named with its table. In a select from one table,
 * Drizzle writes a selected fragment's columns without their table, and inside
 * a subquery that bare name then means the subquery's own column.
 */
const ofApplication = (column: AnyPgColumn) => sql`${applications}.${sql.identifier(column.name)}`;

/**
 * The fee owed: the copy made at publish, or the school's current fee when it
 * had none then, so a fee set late still reaches the family.
 */
export const reregistrationFee = sql<number | null>`coalesce(
  ${ofApplication(applications.reregistrationFee)},
  (
    select settings.reregistration_fee from ${schoolAdmissionSettings} settings
    where settings.admission_cycle_id = ${ofApplication(applications.admissionCycleId)}
      and settings.school_id = ${ofApplication(applications.schoolId)}
  )
)`;

/**
 * The registrasi ulang documents an application owes, as rows of
 * `document_type` and `required`: the list copied at publish, or the school's
 * current list when none was copied, so documents set late still reach the
 * family, as a late fee does.
 */
export function promisedDocuments(application: SQL) {
  return sql`(
    select r.document_type, r.required from ${schema.applicationDocumentRequirements} r
    where r.application_id = ${application} and r.stage = 'REREGISTRATION'
    union all
    select d.document_type, d.required
    from ${schema.documentRequirements} d
    join ${applications} owner on owner.id = ${application}
    where d.admission_cycle_id = owner.admission_cycle_id
      and d.school_id = owner.school_id
      and d.stage = 'REREGISTRATION'
      and not exists (
        select 1 from ${schema.applicationDocumentRequirements} copied
        where copied.application_id = ${application} and copied.stage = 'REREGISTRATION'
      )
  )`;
}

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
        // Asked counts only required ones: a family with nothing it must send could
        // otherwise send nothing, and leave the committee a check with no file to check.
        documents: sql<{ listed: number; asked: number }>`(
          select json_build_object(
            'listed', count(*)::int,
            'asked', count(*) filter (where promised.required)::int
          )
          from ${promisedDocuments(ofApplication(applications.id))} promised
        )`,
        hasAgreement: sql<boolean>`exists (
          select 1 from ${schema.schoolAgreementVersions} v
          where v.school_id = ${ofApplication(applications.schoolId)}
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
        documentsListed: row.documents.listed,
        documentsAsked: row.documents.asked,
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
    where ${applicationEvents.applicationId} = ${ofApplication(applications.id)}
      and ${inArray(applicationEvents.command, commands)}
    order by ${applicationEvents.seq} desc
    limit 1
  )`;
  return {
    command: newest(applicationEvents.command).mapWith(applicationEvents.command),
    at: newest(applicationEvents.createdAt).mapWith(applicationEvents.createdAt),
  };
}
