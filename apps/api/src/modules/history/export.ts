import { schema, type Database, type Transaction } from "@mbs/db";
import { and, asc, eq, inArray } from "drizzle-orm";

import { parseRegistrationNumber } from "../application/registration-number.ts";

const {
  admissionCycles,
  agreementAcceptances,
  applicantProfileVersions,
  applicationAccess,
  applicationDocumentRequirements,
  applicationDocuments,
  applicationEvents,
  applications,
  auditLogs,
  documentReviews,
  files,
  interviewOutcomes,
  interviews,
  notificationAttempts,
  notifications,
  paymentReviews,
  payments,
  schoolAgreementVersions,
  schools,
  staffLoginEmails,
  staffUsers,
} = schema;

export type ApplicationMatch = {
  id: string;
  registrationNumber: string;
  cycleId: string;
  cycleName: string;
};

/** Numbers restart each cycle, so one number can match an application in each. */
export async function findApplications(db: Database, typed: string): Promise<ApplicationMatch[]> {
  const registrationNumber = parseRegistrationNumber(typed);
  if (!registrationNumber) return [];
  return db
    .select({
      id: applications.id,
      registrationNumber: applications.registrationNumber,
      cycleId: admissionCycles.id,
      cycleName: admissionCycles.name,
    })
    .from(applications)
    .innerJoin(admissionCycles, eq(admissionCycles.id, applications.admissionCycleId))
    .where(eq(applications.registrationNumber, registrationNumber))
    .orderBy(asc(admissionCycles.registrationOpenAt));
}

/**
 * The person running an export, as an id: the audit row lands in the exported
 * file, and audit_logs holds ids, never names or addresses.
 */
export async function findStaffId(db: Database, email: string): Promise<string | undefined> {
  const [row] = await db
    .select({ id: staffUsers.id })
    .from(staffLoginEmails)
    .innerJoin(staffUsers, eq(staffUsers.id, staffLoginEmails.staffId))
    .where(
      and(eq(staffLoginEmails.email, email.trim().toLowerCase()), eq(staffUsers.isActive, true)),
    );
  return row?.id;
}

/**
 * One application's whole record, keyed by table, as a family's or a
 * regulator's request needs it. Object keys are kept and no download is
 * signed, so the file opens nothing by itself.
 */
export async function exportHistory(db: Database, match: ApplicationMatch, staffId: string) {
  return db.transaction(
    async (tx) => {
      // Inside the snapshot, so the file holds the record of its own export.
      await tx.insert(auditLogs).values({
        actorType: "STAFF",
        actorId: staffId,
        action: "history.exported",
        entityType: "application",
        entityId: match.id,
      });
      const tables = await readTables(tx, match.id);
      const [school] = await tx
        .select({ key: schools.key })
        .from(schools)
        .where(eq(schools.id, tables.applications[0]!.schoolId));
      return {
        format: 1,
        exportedAt: new Date().toISOString(),
        registrationNumber: match.registrationNumber,
        school: school!.key,
        cycle: { id: match.cycleId, name: match.cycleName },
        tables,
      };
    },
    { isolationLevel: "repeatable read" },
  );
}

async function readTables(tx: Transaction, applicationId: string) {
  const [
    applicationRows,
    profileVersions,
    events,
    access,
    documentRequirements,
    paymentRows,
    documentRows,
    interviewRows,
    notificationRows,
    acceptances,
    audit,
  ] = await Promise.all([
    tx.select().from(applications).where(eq(applications.id, applicationId)),
    tx
      .select()
      .from(applicantProfileVersions)
      .where(eq(applicantProfileVersions.applicationId, applicationId))
      .orderBy(asc(applicantProfileVersions.version)),
    tx
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, applicationId))
      .orderBy(asc(applicationEvents.seq)),
    tx
      .select()
      .from(applicationAccess)
      .where(eq(applicationAccess.applicationId, applicationId))
      .orderBy(asc(applicationAccess.grantedAt), asc(applicationAccess.userId)),
    tx
      .select()
      .from(applicationDocumentRequirements)
      .where(eq(applicationDocumentRequirements.applicationId, applicationId))
      .orderBy(
        asc(applicationDocumentRequirements.stage),
        asc(applicationDocumentRequirements.type),
      ),
    tx
      .select()
      .from(payments)
      .where(eq(payments.applicationId, applicationId))
      .orderBy(asc(payments.createdAt), asc(payments.id)),
    tx
      .select()
      .from(applicationDocuments)
      .where(eq(applicationDocuments.applicationId, applicationId))
      .orderBy(asc(applicationDocuments.createdAt), asc(applicationDocuments.id)),
    tx
      .select()
      .from(interviews)
      .where(eq(interviews.applicationId, applicationId))
      .orderBy(asc(interviews.sequence)),
    tx
      .select()
      .from(notifications)
      .where(eq(notifications.applicationId, applicationId))
      .orderBy(asc(notifications.createdAt), asc(notifications.id)),
    tx
      .select()
      .from(agreementAcceptances)
      .where(eq(agreementAcceptances.applicationId, applicationId))
      .orderBy(asc(agreementAcceptances.createdAt), asc(agreementAcceptances.id)),
    tx
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "application"), eq(auditLogs.entityId, applicationId)))
      .orderBy(asc(auditLogs.createdAt), asc(auditLogs.id)),
  ]);

  const fileIds = [...paymentRows, ...documentRows].map((row) => row.fileId);
  const [fileRows, paymentReviewRows, documentReviewRows, outcomes, attempts, agreements] =
    await Promise.all([
      tx
        .select()
        .from(files)
        .where(inArray(files.id, fileIds))
        .orderBy(asc(files.createdAt), asc(files.id)),
      tx
        .select()
        .from(paymentReviews)
        .where(
          inArray(
            paymentReviews.paymentId,
            paymentRows.map((row) => row.id),
          ),
        )
        .orderBy(asc(paymentReviews.createdAt), asc(paymentReviews.id)),
      tx
        .select()
        .from(documentReviews)
        .where(
          inArray(
            documentReviews.documentId,
            documentRows.map((row) => row.id),
          ),
        )
        .orderBy(asc(documentReviews.createdAt), asc(documentReviews.id)),
      tx
        .select()
        .from(interviewOutcomes)
        .where(
          inArray(
            interviewOutcomes.interviewId,
            interviewRows.map((row) => row.id),
          ),
        )
        .orderBy(asc(interviewOutcomes.createdAt), asc(interviewOutcomes.id)),
      tx
        .select()
        .from(notificationAttempts)
        .where(
          inArray(
            notificationAttempts.notificationId,
            notificationRows.map((row) => row.id),
          ),
        )
        .orderBy(asc(notificationAttempts.notificationId), asc(notificationAttempts.attempt)),
      tx
        .select()
        .from(schoolAgreementVersions)
        .where(
          inArray(
            schoolAgreementVersions.id,
            acceptances.map((row) => row.agreementVersionId),
          ),
        )
        .orderBy(asc(schoolAgreementVersions.version)),
    ]);

  return {
    applications: applicationRows,
    applicant_profile_versions: profileVersions,
    application_events: events,
    application_access: access,
    application_document_requirements: documentRequirements,
    payments: paymentRows,
    payment_reviews: paymentReviewRows,
    application_documents: documentRows,
    document_reviews: documentReviewRows,
    files: fileRows,
    interviews: interviewRows,
    interview_outcomes: outcomes,
    notifications: notificationRows,
    notification_attempts: attempts,
    agreement_acceptances: acceptances,
    school_agreement_versions: agreements,
    audit_logs: audit,
  };
}
