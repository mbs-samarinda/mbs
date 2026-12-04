import type { ApplicantProfile, SchoolKey } from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { inCommitteeScope, pastCycleName } from "../application/committee-repository.ts";
import { snapshotDocumentRequirements } from "../application/repository.ts";
import { reregistrationFee } from "./parts.ts";

type Reader = Database | Transaction;

const {
  agreementAcceptances,
  applicantProfileVersions,
  applicationAccess,
  applicationDocumentRequirements,
  applicationEvents,
  applications,
  payments,
  schoolAdmissionSettings,
  schoolAgreementVersions,
  schools,
} = schema;

/**
 * Copies the registrasi ulang fee and documents onto an application as its
 * result is published, so a later change to the cycle never changes what an
 * accepted family owes.
 */
export async function promiseReregistration(
  tx: Transaction,
  application: { id: string; admissionCycleId: string; schoolId: string },
) {
  await tx
    .update(applications)
    .set({
      reregistrationFee: sql`(
        select ${schoolAdmissionSettings.reregistrationFee} from ${schoolAdmissionSettings}
        where ${and(
          eq(schoolAdmissionSettings.admissionCycleId, application.admissionCycleId),
          eq(schoolAdmissionSettings.schoolId, application.schoolId),
        )}
      )`,
    })
    .where(eq(applications.id, application.id));
  await snapshotDocumentRequirements(tx, application, "REREGISTRATION");
}

const newestProfile = sql<ApplicantProfile>`(
  select ${applicantProfileVersions.data} from ${applicantProfileVersions}
  where ${applicantProfileVersions.applicationId} = ${applications.id}
  order by ${applicantProfileVersions.version} desc
  limit 1
)`;

const childName = sql<string>`${newestProfile}->>'childFullName'`;

export async function loadForFamily(db: Reader, applicationId: string, userId: string) {
  const [found] = await db
    .select({
      id: applications.id,
      stage: applications.stage,
      schoolId: applications.schoolId,
      schoolKey: schools.key,
      childName,
      fee: reregistrationFee,
      proofSentAt: sql<Date | null>`(
        select max(${payments.createdAt}) from ${payments}
        where ${payments.applicationId} = ${applications.id} and ${payments.purpose} = 'REREGISTRATION'
      )`.mapWith(payments.createdAt),
      documentsRequired: sql<number>`(
        select count(*)::int from ${applicationDocumentRequirements} r
        where r.application_id = ${applications.id} and r.stage = 'REREGISTRATION' and r.required
      )`,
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

export async function findNewestAgreement(db: Reader, schoolId: string) {
  const [found] = await db
    .select({
      id: schoolAgreementVersions.id,
      version: schoolAgreementVersions.version,
      body: schoolAgreementVersions.body,
      savedAt: schoolAgreementVersions.createdAt,
    })
    .from(schoolAgreementVersions)
    .where(eq(schoolAgreementVersions.schoolId, schoolId))
    .orderBy(desc(schoolAgreementVersions.version))
    .limit(1);
  return found ?? null;
}

/** The acceptance that counts, with the text of the version it points at. */
export async function findAcceptance(db: Reader, applicationId: string) {
  const [found] = await db
    .select({
      version: schoolAgreementVersions.version,
      body: schoolAgreementVersions.body,
      typedName: agreementAcceptances.typedName,
      at: agreementAcceptances.createdAt,
    })
    .from(agreementAcceptances)
    .innerJoin(
      schoolAgreementVersions,
      eq(schoolAgreementVersions.id, agreementAcceptances.agreementVersionId),
    )
    .where(eq(agreementAcceptances.applicationId, applicationId))
    .orderBy(desc(agreementAcceptances.createdAt))
    .limit(1);
  return found ?? null;
}

export async function insertAcceptance(
  tx: Transaction,
  row: typeof agreementAcceptances.$inferInsert,
) {
  const [inserted] = await tx.insert(agreementAcceptances).values(row).returning();
  return inserted!;
}

const ON_BOARD = ["REREGISTRATION", "ENROLLED"] as const;

/**
 * Each requirement's newest upload and its review, counted. Only the newest
 * upload of a type says where that document stands.
 */
const documentCounts = sql<{ asked: number; verified: number; waiting: number }>`(
  select json_build_object(
    'asked', count(*)::int,
    'verified', count(*) filter (where newest.decision = 'VERIFIED')::int,
    'waiting', count(*) filter (where newest.id is not null and newest.decision is null)::int
  )
  from ${applicationDocumentRequirements} r
  left join lateral (
    select d.id, review.decision
    from ${schema.applicationDocuments} d
    left join ${schema.documentReviews} review on review.document_id = d.id
    where d.application_id = r.application_id and d.stage = r.stage and d.document_type = r.document_type
    order by d.created_at desc
    limit 1
  ) newest on true
  where r.application_id = ${applications.id} and r.stage = 'REREGISTRATION'
)`;

export async function listBoardRows(db: Reader, schoolKeys: readonly SchoolKey[]) {
  return db
    .select({
      applicationId: applications.id,
      stage: applications.stage,
      registrationNumber: applications.registrationNumber,
      schoolKey: schools.key,
      childName,
      guardianName: sql<string>`${newestProfile}->>'guardianName'`,
      pastCycle: pastCycleName,
      waitingPaymentId: sql<string | null>`(
        select p.id from ${payments} p
        where p.application_id = ${applications.id} and p.purpose = 'REREGISTRATION'
          and not exists (select 1 from ${schema.paymentReviews} pr where pr.payment_id = p.id)
        order by p.created_at desc
        limit 1
      )`,
      documents: documentCounts,
      accepted: sql<{ version: number; typedName: string; at: string } | null>`(
        select json_build_object('version', v.version, 'typedName', a.typed_name, 'at', a.created_at)
        from ${agreementAcceptances} a
        join ${schoolAgreementVersions} v on v.id = a.agreement_version_id
        where a.application_id = ${applications.id}
        order by a.created_at desc
        limit 1
      )`,
      enrolledAt: sql<Date | null>`(
        select ${applicationEvents.createdAt} from ${applicationEvents}
        where ${applicationEvents.applicationId} = ${applications.id}
          and ${applicationEvents.command} = 'CONFIRM_ENROLLMENT'
      )`.mapWith(applicationEvents.createdAt),
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(and(inCommitteeScope(schoolKeys), inArray(applications.stage, [...ON_BOARD])))
    .orderBy(asc(applications.registrationNumber));
}

export async function listEnrolled(db: Reader, schoolKey: SchoolKey) {
  return db
    .select({
      registrationNumber: applications.registrationNumber,
      profile: newestProfile,
      enrolledAt: sql<Date>`(
        select ${applicationEvents.createdAt} from ${applicationEvents}
        where ${applicationEvents.applicationId} = ${applications.id}
          and ${applicationEvents.command} = 'CONFIRM_ENROLLMENT'
      )`.mapWith(applicationEvents.createdAt),
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(and(inCommitteeScope([schoolKey]), eq(applications.stage, "ENROLLED")))
    .orderBy(asc(applications.registrationNumber));
}
