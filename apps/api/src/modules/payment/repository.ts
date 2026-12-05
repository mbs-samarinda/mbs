import { PAYMENT_QUEUE_PAGE_SIZE, type PaymentPurpose, type SchoolKey } from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { and, asc, count, desc, eq, isNull, or, sql } from "drizzle-orm";

import {
  fromPastCycle,
  inCommitteeScope,
  pastCycleName,
} from "../application/committee-repository.ts";
import { reregistrationFee } from "../reregistration/parts.ts";

type Reader = Database | Transaction;

const {
  applicantProfileVersions,
  applicationAccess,
  applications,
  files,
  paymentReviews,
  payments,
  schools,
} = schema;

export type PaymentRow = typeof payments.$inferSelect;

const newestProfile = (column: string) =>
  sql<string>`(
    select ${applicantProfileVersions.data}->>${sql.raw(`'${column}'`)}
    from ${applicantProfileVersions}
    where ${applicantProfileVersions.applicationId} = ${applications.id}
    order by ${applicantProfileVersions.version} desc
    limit 1
  )`;

export async function insertPayment(
  tx: Transaction,
  row: typeof payments.$inferInsert,
): Promise<PaymentRow> {
  const [inserted] = await tx.insert(payments).values(row).returning();
  return inserted!;
}

export async function insertReview(tx: Transaction, row: typeof paymentReviews.$inferInsert) {
  await tx.insert(paymentReviews).values(row);
}

export async function listAttempts(tx: Reader, applicationId: string, purpose: PaymentPurpose) {
  return tx
    .select({
      id: payments.id,
      amountDue: payments.amountDue,
      sentAt: payments.createdAt,
      objectKey: files.objectKey,
      contentType: files.contentType,
      byteSize: files.byteSize,
      decision: paymentReviews.decision,
      reason: paymentReviews.reason,
    })
    .from(payments)
    .innerJoin(files, eq(files.id, payments.fileId))
    .leftJoin(paymentReviews, eq(paymentReviews.paymentId, payments.id))
    .where(and(eq(payments.applicationId, applicationId), eq(payments.purpose, purpose)))
    .orderBy(asc(payments.createdAt));
}

const PAYMENT_FOR_STAFF = {
  payment: payments,
  schoolKey: schools.key,
  childName: newestProfile("childFullName"),
  guardianName: newestProfile("guardianName"),
  registrationNumber: applications.registrationNumber,
  file: { objectKey: files.objectKey, contentType: files.contentType, byteSize: files.byteSize },
  decided: sql<boolean>`exists (
    select 1 from ${paymentReviews} where ${paymentReviews.paymentId} = ${payments.id}
  )`,
};

export async function findPaymentForStaff(
  tx: Reader,
  paymentId: string,
  schoolKeys: readonly SchoolKey[],
) {
  const [found] = await tx
    .select(PAYMENT_FOR_STAFF)
    .from(payments)
    .innerJoin(applications, eq(applications.id, payments.applicationId))
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .innerJoin(files, eq(files.id, payments.fileId))
    .where(and(eq(payments.id, paymentId), inCommitteeScope(schoolKeys)))
    .limit(1);
  return found ?? null;
}

export async function loadApplicationForPayment(tx: Reader, applicationId: string, userId: string) {
  const [found] = await tx
    .select({
      id: applications.id,
      admissionCycleId: applications.admissionCycleId,
      registrationNumber: applications.registrationNumber,
      registrationFee: applications.registrationFee,
      reregistrationFee,
      stage: applications.stage,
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

export async function lockPaymentForReview(tx: Transaction, paymentId: string) {
  const [found] = await tx
    .select(PAYMENT_FOR_STAFF)
    .from(payments)
    .innerJoin(applications, eq(applications.id, payments.applicationId))
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .innerJoin(files, eq(files.id, payments.fileId))
    .where(eq(payments.id, paymentId))
    .limit(1)
    .for("update", { of: payments });
  return found ?? null;
}

/**
 * Which attempt this is, so the desk can say "unggahan ke-N".
 *
 * The time it compares against is read inside the query. A `timestamptz` keeps
 * microseconds and a JavaScript `Date` keeps milliseconds, so a value that went
 * through Node would be rounded down and the row would not count itself.
 */
export async function countAttemptsUpTo(tx: Reader, payment: PaymentRow) {
  const [row] = await tx
    .select({ attempt: sql<number>`count(*)::int` })
    .from(payments)
    .where(
      and(
        eq(payments.applicationId, payment.applicationId),
        eq(payments.purpose, payment.purpose),
        sql`${payments.createdAt} <= (
          select earlier.created_at from ${payments} earlier where earlier.id = ${payment.id}
        )`,
      ),
    );
  return row?.attempt ?? 1;
}

export async function listWaitingProofs(
  tx: Reader,
  schoolKeys: readonly SchoolKey[],
  page: number,
) {
  // A registrasi ulang proof waits while the stage stays REREGISTRATION. Its
  // part refuses a second proof while one is unchecked, so an unreviewed one
  // there is always the newest.
  const waiting = and(
    isNull(paymentReviews.id),
    inCommitteeScope(schoolKeys),
    or(
      and(eq(applications.stage, "PAYMENT_REVIEW"), eq(payments.purpose, "REGISTRATION")),
      and(eq(applications.stage, "REREGISTRATION"), eq(payments.purpose, "REREGISTRATION")),
    ),
  );

  const [[total], rows] = await Promise.all([
    tx
      .select({
        total: count(),
        carried: sql<number>`count(*) filter (where ${fromPastCycle})::int`,
      })
      .from(payments)
      .innerJoin(applications, eq(applications.id, payments.applicationId))
      .innerJoin(schools, eq(schools.id, applications.schoolId))
      .leftJoin(paymentReviews, eq(paymentReviews.paymentId, payments.id))
      .where(waiting),
    tx
      .select({
        paymentId: payments.id,
        purpose: payments.purpose,
        applicationId: applications.id,
        registrationNumber: applications.registrationNumber,
        schoolKey: schools.key,
        amountDue: payments.amountDue,
        sentAt: payments.createdAt,
        childName: newestProfile("childFullName"),
        pastCycle: pastCycleName,
        attempt: sql<number>`(
          select count(*)::int from ${payments} earlier
          where earlier.application_id = ${applications.id}
            and earlier.purpose = ${payments.purpose}
            and earlier.created_at <= ${payments.createdAt}
        )`,
      })
      .from(payments)
      .innerJoin(applications, eq(applications.id, payments.applicationId))
      .innerJoin(schools, eq(schools.id, applications.schoolId))
      .leftJoin(paymentReviews, eq(paymentReviews.paymentId, payments.id))
      .where(waiting)
      .orderBy(asc(payments.createdAt))
      .limit(PAYMENT_QUEUE_PAGE_SIZE)
      .offset((page - 1) * PAYMENT_QUEUE_PAGE_SIZE),
  ]);

  return { rows, total: total?.total ?? 0, carried: total?.carried ?? 0 };
}

export async function findNewestPayment(
  tx: Reader,
  applicationId: string,
  purpose: PaymentPurpose,
) {
  const [found] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.applicationId, applicationId), eq(payments.purpose, purpose)))
    .orderBy(desc(payments.createdAt))
    .limit(1);
  return found ?? null;
}
