import type {
  ActorType,
  ApplicantProfile,
  ApplicationCommand,
  ApplicationStage,
  DocumentStage,
  InterviewMode,
} from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { END_STAGES } from "@mbs/school-config";
import { and, asc, countDistinct, desc, eq, ne, notInArray, sql } from "drizzle-orm";

import { takesPart } from "../admission/repository.ts";

export type ApplicationRow = typeof schema.applications.$inferSelect;
export type ApplicationEventRow = typeof schema.applicationEvents.$inferSelect;

/**
 * The terms are read only after the locks are held, in their own statement. A
 * query that waits on a row lock re-reads the locked row but keeps its older
 * view of the rows joined to it, so a settings save it waited for would go
 * unseen.
 */
export async function lockForSubmission(tx: Transaction, cycleId: string, schoolKey: string) {
  const cycle = await tx
    .select({ id: schema.admissionCycles.id })
    .from(schema.admissionCycles)
    .where(eq(schema.admissionCycles.id, cycleId))
    .for("share");
  if (cycle.length === 0) return null;

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('applications.registration_seq'), hashtext(${cycleId} || ':' || ${schoolKey}))`,
  );

  const { registrationOpenAt, registrationCloseAt } = schema.admissionCycles;
  const rows = await tx
    .select({
      status: schema.admissionCycles.status,
      defaultFee: schema.admissionCycles.defaultFee,
      // clock_timestamp(), not now(): now() is when the transaction began,
      // before any wait for the locks.
      inWindow: sql<boolean>`clock_timestamp() >= ${registrationOpenAt} and clock_timestamp() < ${registrationCloseAt}`,
      schoolId: schema.schools.id,
      feeOverride: schema.schoolAdmissionSettings.feeOverride,
      isEnabled: takesPart,
    })
    .from(schema.admissionCycles)
    .innerJoin(schema.schools, eq(schema.schools.key, schoolKey))
    .leftJoin(
      schema.schoolAdmissionSettings,
      and(
        eq(schema.schoolAdmissionSettings.admissionCycleId, schema.admissionCycles.id),
        eq(schema.schoolAdmissionSettings.schoolId, schema.schools.id),
      ),
    )
    .where(eq(schema.admissionCycles.id, cycleId));

  return rows[0] ?? null;
}

export async function nextRegistrationSeq(tx: Transaction, cycleId: string, schoolId: string) {
  const [row] = await tx
    .select({
      next: sql<number>`coalesce(max(${schema.applications.registrationSeq}), 0)::int + 1`,
    })
    .from(schema.applications)
    .where(
      and(
        eq(schema.applications.admissionCycleId, cycleId),
        eq(schema.applications.schoolId, schoolId),
      ),
    );
  return row!.next;
}

export async function isNikTaken(tx: Transaction, cycleId: string, schoolId: string, nik: string) {
  const rows = await tx
    .select({ id: schema.applications.id })
    .from(schema.applications)
    .where(
      and(
        eq(schema.applications.admissionCycleId, cycleId),
        eq(schema.applications.schoolId, schoolId),
        eq(schema.applications.nik, nik),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The same child at the same school, still open, in some other cycle. The same
 * rows the committee carries over, so what it sees and what a family may do
 * agree. Only one cycle is OPEN at a time, so a submit meets no other cycle's
 * uncommitted row; the worst race is staff ending the earlier one at that
 * moment, and the family retries.
 */
export async function isNikOpenInAnotherCycle(
  tx: Transaction,
  { cycleId, schoolId, nik }: { cycleId: string; schoolId: string; nik: string },
) {
  const rows = await tx
    .select({ id: schema.applications.id })
    .from(schema.applications)
    .where(
      and(
        ne(schema.applications.admissionCycleId, cycleId),
        eq(schema.applications.schoolId, schoolId),
        eq(schema.applications.nik, nik),
        notInArray(schema.applications.stage, [...END_STAGES]),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Held until the transaction ends, so one account's submits take turns at every school. */
export async function lockAccount(tx: Transaction, userId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('applications.account'), hashtext(${userId}))`,
  );
}

/**
 * The other children this account registered in the cycle, at any stage. A child
 * at two schools is one. Needs the account lock. A later NIK edit is not counted.
 */
export async function countOtherChildren(
  tx: Transaction,
  { cycleId, userId, nik }: { cycleId: string; userId: string; nik: string },
) {
  const [row] = await tx
    .select({ children: countDistinct(schema.applications.nik) })
    .from(schema.applications)
    .where(
      and(
        eq(schema.applications.admissionCycleId, cycleId),
        eq(schema.applications.createdByUserId, userId),
        ne(schema.applications.nik, nik),
      ),
    );
  return row!.children;
}

export async function insertApplication(
  tx: Transaction,
  values: Omit<typeof schema.applications.$inferInsert, "createdAt">,
) {
  const [row] = await tx
    .insert(schema.applications)
    .values({ ...values, createdAt: sql`clock_timestamp()` })
    .returning();
  return row!;
}

export async function snapshotDocumentRequirements(
  tx: Transaction,
  application: { id: string; admissionCycleId: string; schoolId: string },
  stage: DocumentStage,
) {
  await tx.execute(sql`
    insert into ${schema.applicationDocumentRequirements} (application_id, stage, document_type, required)
    select ${application.id}, stage, document_type, required
    from ${schema.documentRequirements}
    where admission_cycle_id = ${application.admissionCycleId}
      and school_id = ${application.schoolId}
      and stage = ${stage}
  `);
}

export async function grantAccess(tx: Transaction, applicationId: string, userId: string) {
  await tx.insert(schema.applicationAccess).values({ applicationId, userId });
}

export async function hasAccess(tx: Transaction, applicationId: string, userId: string) {
  const rows = await tx
    .select({ userId: schema.applicationAccess.userId })
    .from(schema.applicationAccess)
    .where(
      and(
        eq(schema.applicationAccess.applicationId, applicationId),
        eq(schema.applicationAccess.userId, userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function insertProfileVersion(
  tx: Transaction,
  values: { applicationId: string; version: number; data: ApplicantProfile; authorUserId: string },
) {
  const [row] = await tx.insert(schema.applicantProfileVersions).values(values).returning();
  return row!;
}

export async function findLatestProfileVersion(tx: Transaction, applicationId: string) {
  const rows = await tx
    .select()
    .from(schema.applicantProfileVersions)
    .where(eq(schema.applicantProfileVersions.applicationId, applicationId))
    .orderBy(desc(schema.applicantProfileVersions.version))
    .limit(1);
  return rows[0] ?? null;
}

export async function findProfileVersion(tx: Transaction, applicationId: string, version: number) {
  const rows = await tx
    .select()
    .from(schema.applicantProfileVersions)
    .where(
      and(
        eq(schema.applicantProfileVersions.applicationId, applicationId),
        eq(schema.applicantProfileVersions.version, version),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function lockApplication(tx: Transaction, applicationId: string) {
  const rows = await tx
    .select({ application: schema.applications, schoolKey: schema.schools.key })
    .from(schema.applications)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.applications.schoolId))
    .where(eq(schema.applications.id, applicationId))
    .for("update", { of: schema.applications });
  return rows[0] ?? null;
}

export async function findEventByIdempotencyKey(
  db: Database | Transaction,
  actorType: ActorType,
  actorId: string,
  idempotencyKey: string,
) {
  const rows = await db
    .select()
    .from(schema.applicationEvents)
    .where(
      and(
        eq(schema.applicationEvents.actorType, actorType),
        eq(schema.applicationEvents.actorId, actorId),
        eq(schema.applicationEvents.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function findNewestEventOf(
  tx: Transaction,
  applicationId: string,
  command: ApplicationCommand,
) {
  const rows = await tx
    .select()
    .from(schema.applicationEvents)
    .where(
      and(
        eq(schema.applicationEvents.applicationId, applicationId),
        eq(schema.applicationEvents.command, command),
      ),
    )
    .orderBy(desc(schema.applicationEvents.seq))
    .limit(1);
  return rows[0] ?? null;
}

export async function findApplicationById(tx: Transaction, applicationId: string) {
  const rows = await tx
    .select()
    .from(schema.applications)
    .where(eq(schema.applications.id, applicationId))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertEvent(
  tx: Transaction,
  values: Omit<typeof schema.applicationEvents.$inferInsert, "createdAt">,
) {
  const [row] = await tx
    .insert(schema.applicationEvents)
    .values({ ...values, createdAt: sql`clock_timestamp()` })
    .returning();
  return row!;
}

export async function recordEventOnApplication(
  tx: Transaction,
  applicationId: string,
  values: {
    eventId: string;
    stage: ApplicationStage;
    lastEventSeq: number;
    stageChanged: boolean;
    interviewMode: InterviewMode | undefined;
  },
) {
  const { applicationEvents } = schema;
  const writtenAt = sql`(select ${applicationEvents.createdAt} from ${applicationEvents} where ${applicationEvents.id} = ${values.eventId})`;
  const [row] = await tx
    .update(schema.applications)
    .set({
      stage: values.stage,
      lastEventSeq: values.lastEventSeq,
      interviewMode: values.interviewMode,
      stageChangedAt: values.stageChanged ? writtenAt : undefined,
      updatedAt: writtenAt,
    })
    .where(eq(schema.applications.id, applicationId))
    .returning();
  return row!;
}

export async function findApplicationForUser(db: Database, applicationId: string, userId: string) {
  const rows = await applicationsForUser(db, userId)
    .where(eq(schema.applications.id, applicationId))
    .limit(1);
  return rows[0] ?? null;
}

export async function listApplicationsForUser(db: Database, userId: string) {
  return applicationsForUser(db, userId).orderBy(
    desc(schema.applications.createdAt),
    desc(schema.applications.id),
  );
}

const newestChildName = sql<string>`(
  select ${schema.applicantProfileVersions.data}->>'childFullName' from ${schema.applicantProfileVersions}
  where ${schema.applicantProfileVersions.applicationId} = ${schema.applications.id}
  order by ${schema.applicantProfileVersions.version} desc limit 1
)`;

/** The only read a family's screens start from. Access is the join, not a filter to forget. */
function applicationsForUser(db: Database, userId: string) {
  const { applications } = schema;
  return db
    .select({
      id: applications.id,
      admissionCycleId: applications.admissionCycleId,
      registrationNumber: applications.registrationNumber,
      schoolKey: schema.schools.key,
      stage: applications.stage,
      registrationFee: applications.registrationFee,
      interviewMode: applications.interviewMode,
      childName: newestChildName,
    })
    .from(applications)
    .innerJoin(
      schema.applicationAccess,
      and(
        eq(schema.applicationAccess.applicationId, applications.id),
        eq(schema.applicationAccess.userId, userId),
      ),
    )
    .innerJoin(schema.schools, eq(schema.schools.id, applications.schoolId))
    .$dynamic();
}

/**
 * The number and the NIK are matched in one statement, so a number that does not
 * exist takes the same work as a wrong NIK. Numbers start over each cycle.
 */
export async function findApplicationByNumber(
  tx: Transaction,
  registrationNumber: string,
  nik: string,
) {
  const { applications, admissionCycles } = schema;
  const rows = await tx
    .select({
      id: applications.id,
      registrationNumber: applications.registrationNumber,
      schoolKey: schema.schools.key,
      stage: applications.stage,
      registrationFee: applications.registrationFee,
      childName: newestChildName,
    })
    .from(applications)
    .innerJoin(schema.schools, eq(schema.schools.id, applications.schoolId))
    .innerJoin(admissionCycles, eq(admissionCycles.id, applications.admissionCycleId))
    .where(and(eq(applications.registrationNumber, registrationNumber), eq(applications.nik, nik)))
    .orderBy(desc(admissionCycles.registrationOpenAt), desc(admissionCycles.id))
    .limit(1);
  return rows[0] ?? null;
}

export async function listFamilyVisibleEvents(db: Database | Transaction, applicationId: string) {
  const { applicationEvents } = schema;
  return db
    .select({
      command: applicationEvents.command,
      createdAt: applicationEvents.createdAt,
      actorType: applicationEvents.actorType,
      payload: applicationEvents.payload,
    })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        eq(applicationEvents.familyVisible, true),
      ),
    )
    .orderBy(asc(applicationEvents.seq));
}

export async function listPromisedDocuments(
  db: Database,
  applicationId: string,
  stage: DocumentStage,
) {
  const { applicationDocumentRequirements } = schema;
  return db
    .select({
      type: applicationDocumentRequirements.type,
      required: applicationDocumentRequirements.required,
    })
    .from(applicationDocumentRequirements)
    .where(
      and(
        eq(applicationDocumentRequirements.applicationId, applicationId),
        eq(applicationDocumentRequirements.stage, stage),
      ),
    )
    .orderBy(asc(applicationDocumentRequirements.type));
}

export async function updateApplicationNik(tx: Transaction, applicationId: string, nik: string) {
  await tx
    .update(schema.applications)
    .set({ nik, updatedAt: sql`clock_timestamp()` })
    .where(eq(schema.applications.id, applicationId));
}
