import {
  DOCUMENT_QUEUE_PAGE_SIZE,
  type DocumentStage,
  type DocumentType,
  type SchoolKey,
} from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { and, asc, count, eq, inArray, or, sql } from "drizzle-orm";

import {
  fromPastCycle,
  inCommitteeScope,
  pastCycleName,
} from "../application/committee-repository.ts";
import { newestPartStep, promisedDocuments } from "../reregistration/parts.ts";

type Reader = Database | Transaction;

const {
  applicantProfileVersions,
  applicationAccess,
  applicationDocumentRequirements,
  applicationDocuments,
  applications,
  documentReviews,
  files,
  schools,
} = schema;

/** Both jobs the desk does, in the order a staff member meets them. */
export const DESK_STAGES = ["DOCUMENTS_REVIEW", "SCREENING"] as const;

const newestProfile = (column: string) =>
  sql<string>`(
    select ${applicantProfileVersions.data}->>${sql.raw(`'${column}'`)}
    from ${applicantProfileVersions}
    where ${applicantProfileVersions.applicationId} = ${applications.id}
    order by ${applicantProfileVersions.version} desc
    limit 1
  )`;

export async function insertDocument(
  tx: Transaction,
  row: typeof applicationDocuments.$inferInsert,
) {
  const [inserted] = await tx.insert(applicationDocuments).values(row).returning();
  return inserted!;
}

export async function insertDocumentReview(
  tx: Transaction,
  row: typeof documentReviews.$inferInsert,
) {
  await tx.insert(documentReviews).values(row);
}

export async function loadApplicationForFamily(tx: Reader, applicationId: string, userId: string) {
  const [found] = await tx
    .select({
      id: applications.id,
      stage: applications.stage,
      interviewMode: applications.interviewMode,
      registrationNumber: applications.registrationNumber,
      schoolKey: schools.key,
      childName: newestProfile("childFullName"),
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .innerJoin(
      applicationAccess,
      and(
        eq(applicationAccess.applicationId, applications.id),
        eq(applicationAccess.userId, userId),
      ),
    )
    .where(eq(applications.id, applicationId))
    .limit(1);
  return found ?? null;
}

export async function findApplicationForStaff(
  tx: Reader,
  applicationId: string,
  schoolKeys: readonly SchoolKey[],
) {
  const [found] = await tx
    .select({
      id: applications.id,
      stage: applications.stage,
      interviewMode: applications.interviewMode,
      registrationNumber: applications.registrationNumber,
      schoolKey: schools.key,
      childName: newestProfile("childFullName"),
      guardianName: newestProfile("guardianName"),
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(and(eq(applications.id, applicationId), inCommitteeScope(schoolKeys)))
    .limit(1);
  return found ?? null;
}

/**
 * What the application was asked for when it was created, never what the cycle
 * asks for today. Required first, so both screens read in the same order.
 */
export async function listRequirements(tx: Reader, applicationId: string, stage: DocumentStage) {
  if (stage === "REREGISTRATION") {
    const rows = await tx.execute<{ type: DocumentType; required: boolean }>(sql`
      select document_type as type, required
      from ${promisedDocuments(sql`${applicationId}::uuid`)} promised
      order by required desc, document_type
    `);
    return [...rows];
  }
  return tx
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
    .orderBy(
      sql`${applicationDocumentRequirements.required} desc`,
      applicationDocumentRequirements.type,
    );
}

/** Every upload for one application, oldest first, with the review it carries. */
export async function listUploads(tx: Reader, applicationId: string, stage: DocumentStage) {
  return tx
    .select({
      id: applicationDocuments.id,
      type: applicationDocuments.type,
      sentAt: applicationDocuments.createdAt,
      objectKey: files.objectKey,
      contentType: files.contentType,
      byteSize: files.byteSize,
      decision: documentReviews.decision,
      reason: documentReviews.reason,
      reviewedAt: documentReviews.createdAt,
    })
    .from(applicationDocuments)
    .innerJoin(files, eq(files.id, applicationDocuments.fileId))
    .leftJoin(documentReviews, eq(documentReviews.documentId, applicationDocuments.id))
    .where(
      and(
        eq(applicationDocuments.applicationId, applicationId),
        eq(applicationDocuments.stage, stage),
      ),
    )
    .orderBy(asc(applicationDocuments.createdAt));
}

export type Upload = Awaited<ReturnType<typeof listUploads>>[number];

/**
 * Locks the uploads a sitting is about, so two staff members cannot both decide
 * the same file. Returns them with the review each already has.
 */
export async function lockDocumentsForReview(
  tx: Transaction,
  applicationId: string,
  documentIds: readonly string[],
) {
  return tx
    .select({
      id: applicationDocuments.id,
      type: applicationDocuments.type,
      sentAt: applicationDocuments.createdAt,
      decided: sql<boolean>`exists (
        select 1 from ${documentReviews} where ${documentReviews.documentId} = ${applicationDocuments.id}
      )`,
    })
    .from(applicationDocuments)
    .where(
      and(
        eq(applicationDocuments.applicationId, applicationId),
        inArray(applicationDocuments.id, [...documentIds]),
      ),
    )
    .for("update", { of: applicationDocuments });
}

export async function listWaitingApplications(
  tx: Reader,
  schoolKeys: readonly SchoolKey[],
  page: number,
) {
  const sent = newestPartStep("DOCUMENTS");
  const reregistration = and(
    eq(applications.stage, "REREGISTRATION"),
    sql`${sent.command} = 'SUBMIT_REREGISTRATION'`,
  );
  const waiting = and(
    inCommitteeScope(schoolKeys),
    or(inArray(applications.stage, [...DESK_STAGES]), reregistration),
  );
  const waitingSince = sql<Date>`case when ${applications.stage} = 'REREGISTRATION'
    then ${sent.at} else ${applications.stageChangedAt} end`.mapWith(applications.stageChangedAt);
  const documentCount = sql<number>`(
    select count(distinct ${applicationDocuments.type})::int
    from ${applicationDocuments}
    where ${applicationDocuments.applicationId} = ${applications.id}
      and ${applicationDocuments.stage} = case when ${applications.stage} = 'REREGISTRATION'
        then 'REREGISTRATION'::document_stage else 'REGISTRATION'::document_stage end
  )`;

  const [[totals], rows] = await Promise.all([
    tx
      .select({
        total: count(),
        carried: sql<number>`count(*) filter (where ${fromPastCycle})::int`,
        screening: sql<number>`count(*) filter (where ${applications.stage} = 'SCREENING')::int`,
      })
      .from(applications)
      .innerJoin(schools, eq(schools.id, applications.schoolId))
      .where(waiting),
    tx
      .select({
        applicationId: applications.id,
        registrationNumber: applications.registrationNumber,
        schoolKey: schools.key,
        stage: applications.stage,
        waitingSince,
        childName: newestProfile("childFullName"),
        pastCycle: pastCycleName,
        documentCount,
      })
      .from(applications)
      .innerJoin(schools, eq(schools.id, applications.schoolId))
      .where(waiting)
      .orderBy(asc(waitingSince))
      .limit(DOCUMENT_QUEUE_PAGE_SIZE)
      .offset((page - 1) * DOCUMENT_QUEUE_PAGE_SIZE),
  ]);

  return {
    rows,
    total: totals?.total ?? 0,
    carried: totals?.carried ?? 0,
    screening: totals?.screening ?? 0,
  };
}
