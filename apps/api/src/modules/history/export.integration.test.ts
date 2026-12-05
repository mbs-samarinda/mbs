import { randomUUID } from "node:crypto";

import { ApplicantProfile } from "@mbs/api-contract";
import { createDatabase, schema, type Database } from "@mbs/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { resetTables } from "../../test/reset.ts";
import { exportHistory, findApplications, findStaffId } from "./export.ts";

const db: Database = createDatabase(
  process.env.DATABASE_URL ?? "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core",
);

afterAll(() => db.$client.end());

const DAY = 86_400_000;
const STAFF_ID = "00000000-0000-4000-8000-0000000000e1";
let agreementVersion = 0;

beforeEach(async () => {
  await resetTables(db, [
    schema.auditLogs,
    schema.agreementAcceptances,
    schema.schoolAgreementVersions,
    schema.notificationAttempts,
    schema.notifications,
    schema.interviewOutcomes,
    schema.interviews,
    schema.documentReviews,
    schema.applicationDocuments,
    schema.paymentReviews,
    schema.payments,
    schema.files,
    schema.applicationEvents,
    schema.applicantProfileVersions,
    schema.applicationDocumentRequirements,
    schema.applicationAccess,
    schema.applications,
    schema.admissionCycles,
    schema.staffLoginEmails,
    schema.staffUsers,
    schema.user,
  ]);
  await db
    .insert(schema.schools)
    .values([{ key: "smp" }, { key: "smk" }, { key: "sma" }])
    .onConflictDoNothing();
  await db.insert(schema.staffUsers).values({ id: STAFF_ID, name: "Panitia", role: "STAFF" });
});

async function cycle(name: string, openedDaysAgo: number) {
  const [row] = await db
    .insert(schema.admissionCycles)
    .values({
      name,
      registrationOpenAt: new Date(Date.now() - openedDaysAgo * DAY),
      registrationCloseAt: new Date(Date.now() - (openedDaysAgo - 30) * DAY),
      resultPublishAt: new Date(Date.now() - (openedDaysAgo - 40) * DAY),
      defaultFee: 150_000,
    })
    .returning();
  return row!.id;
}

async function schoolId(key: string) {
  const [row] = await db.select().from(schema.schools).where(eq(schema.schools.key, key));
  return row!.id;
}

/** An application with at least one row in every table that hangs off it. */
async function seedApplication(cycleId: string, school: string, seq: number) {
  const tag = randomUUID().slice(0, 8);
  const userId = `family-${tag}`;
  const sid = await schoolId(school);
  await db.insert(schema.user).values({ id: userId, name: `Wali ${tag}`, email: `${tag}@x.test` });
  const [application] = await db
    .insert(schema.applications)
    .values({
      admissionCycleId: cycleId,
      schoolId: sid,
      registrationSeq: seq,
      registrationNumber: `${school.toUpperCase()}-${String(seq).padStart(4, "0")}`,
      stage: "INTERVIEW_SCHEDULED",
      nik: String(6_400_000_000_000_000 + seq + Math.floor(Math.random() * 1e6)),
      registrationFee: 150_000,
      lastEventSeq: 2,
      createdByUserId: userId,
    })
    .returning();
  const applicationId = application!.id;
  await db.insert(schema.applicationAccess).values({ applicationId, userId });
  await db.insert(schema.applicantProfileVersions).values({
    applicationId,
    version: 1,
    data: ApplicantProfile.parse({
      childFullName: `Anak ${tag}`,
      nik: "6471010101140001",
      birthDate: "2014-01-01",
      sex: "FEMALE",
      schoolOfOrigin: "SD Negeri 1 Samarinda",
      guardianName: `Wali ${tag}`,
      guardianRelation: "MOTHER",
      guardianPhone: "081234567890",
    }),
    authorUserId: userId,
  });
  const [submit, note] = await db
    .insert(schema.applicationEvents)
    .values([
      {
        applicationId,
        seq: 1,
        command: "SUBMIT",
        toStage: "PAYMENT_DUE",
        actorType: "FAMILY",
        actorId: userId,
        familyVisible: true,
        payload: { payloadVersion: 1 },
        payloadVersion: 1,
      },
      {
        applicationId,
        seq: 2,
        command: "ADD_NOTE",
        fromStage: "INTERVIEW_SCHEDULED",
        toStage: "INTERVIEW_SCHEDULED",
        actorType: "STAFF",
        actorId: STAFF_ID,
        familyVisible: false,
        payload: { payloadVersion: 1, note: `Catatan ${tag}` },
        payloadVersion: 1,
      },
    ])
    .returning();
  await db.insert(schema.applicationDocumentRequirements).values({
    applicationId,
    stage: "REGISTRATION",
    type: "KARTU_KELUARGA",
    required: true,
  });
  const [proof, scan] = await db
    .insert(schema.files)
    .values(
      ["payment-proofs", "application-documents"].map((prefix) => ({
        objectKey: `${prefix}/${randomUUID()}`,
        byteSize: 1_000,
        contentType: "image/jpeg",
        sha256: "aGFzaA==",
        uploadedByUserId: userId,
      })),
    )
    .returning();
  const [payment] = await db
    .insert(schema.payments)
    .values({
      applicationId,
      purpose: "REGISTRATION",
      amountDue: 150_000,
      method: "BANK_TRANSFER",
      fileId: proof!.id,
      createdByUserId: userId,
    })
    .returning();
  await db
    .insert(schema.paymentReviews)
    .values({ paymentId: payment!.id, decision: "APPROVED", reviewedByStaffId: STAFF_ID });
  const [document] = await db
    .insert(schema.applicationDocuments)
    .values({
      applicationId,
      stage: "REGISTRATION",
      type: "KARTU_KELUARGA",
      fileId: scan!.id,
      createdByUserId: userId,
    })
    .returning();
  await db
    .insert(schema.documentReviews)
    .values({ documentId: document!.id, decision: "VERIFIED", reviewedByStaffId: STAFF_ID });
  const [interview] = await db
    .insert(schema.interviews)
    .values({
      applicationId,
      sequence: 1,
      mode: "OFFLINE",
      startsAt: new Date(Date.now() + DAY),
      interviewerStaffId: STAFF_ID,
      place: "Ruang 1",
      createdByStaffId: STAFF_ID,
    })
    .returning();
  await db
    .insert(schema.interviewOutcomes)
    .values({ interviewId: interview!.id, outcome: "ATTENDED", recordedByStaffId: STAFF_ID });
  const [notification] = await db
    .insert(schema.notifications)
    .values({
      applicationId,
      eventId: submit!.id,
      userId,
      channel: "EMAIL",
      templateKey: "submitted",
      templateVersion: 1,
      recipient: `${tag}@x.test`,
      subject: "Pendaftaran diterima",
      bodyText: "Terima kasih.",
    })
    .returning();
  await db
    .insert(schema.notificationAttempts)
    .values({ notificationId: notification!.id, attempt: 1, outcome: "SENT" });
  const [agreement] = await db
    .insert(schema.schoolAgreementVersions)
    .values({
      schoolId: sid,
      version: ++agreementVersion,
      body: `Ketentuan ${tag}`,
      createdByStaffId: STAFF_ID,
    })
    .returning();
  await db.insert(schema.agreementAcceptances).values({
    applicationId,
    agreementVersionId: agreement!.id,
    typedName: `Wali ${tag}`,
    userId,
  });
  await db.insert(schema.auditLogs).values({
    actorType: "STAFF",
    actorId: STAFF_ID,
    action: "application.viewed",
    entityType: "application",
    entityId: applicationId,
  });
  return { applicationId, tag, noteId: note!.id };
}

async function rowIdsOf(applicationId: string) {
  const rows = await db.execute<{ table: string; id: string }>(sql`
    select 'applications' as table, id::text from applications where id = ${applicationId}
    union all select 'applicant_profile_versions', id::text from applicant_profile_versions where application_id = ${applicationId}
    union all select 'application_events', id::text from application_events where application_id = ${applicationId}
    union all select 'application_access', user_id from application_access where application_id = ${applicationId}
    union all select 'application_document_requirements', document_type::text from application_document_requirements where application_id = ${applicationId}
    union all select 'payments', id::text from payments where application_id = ${applicationId}
    union all select 'payment_reviews', r.id::text from payment_reviews r join payments p on p.id = r.payment_id where p.application_id = ${applicationId}
    union all select 'application_documents', id::text from application_documents where application_id = ${applicationId}
    union all select 'document_reviews', r.id::text from document_reviews r join application_documents d on d.id = r.document_id where d.application_id = ${applicationId}
    union all select 'files', f.id::text from files f where f.id in (
      select file_id from payments where application_id = ${applicationId}
      union select file_id from application_documents where application_id = ${applicationId})
    union all select 'interviews', id::text from interviews where application_id = ${applicationId}
    union all select 'interview_outcomes', o.id::text from interview_outcomes o join interviews i on i.id = o.interview_id where i.application_id = ${applicationId}
    union all select 'notifications', id::text from notifications where application_id = ${applicationId}
    union all select 'notification_attempts', a.id::text from notification_attempts a join notifications n on n.id = a.notification_id where n.application_id = ${applicationId}
    union all select 'agreement_acceptances', id::text from agreement_acceptances where application_id = ${applicationId}
    union all select 'school_agreement_versions', v.id::text from school_agreement_versions v join agreement_acceptances a on a.agreement_version_id = v.id where a.application_id = ${applicationId}
    union all select 'audit_logs', id::text from audit_logs where entity_type = 'application' and entity_id = ${applicationId}
  `);
  const byTable = new Map<string, string[]>();
  for (const row of rows) byTable.set(row.table, [...(byTable.get(row.table) ?? []), row.id]);
  return byTable;
}

function idsIn(rows: readonly Record<string, unknown>[], table: string) {
  const column =
    table === "application_access"
      ? "userId"
      : table === "application_document_requirements"
        ? "type"
        : "id";
  return rows.map((row) => String(row[column]));
}

describe("history export", () => {
  it("holds every row of the application, and nothing of another", async () => {
    const cycleId = await cycle("2027/2028", 1);
    const mine = await seedApplication(cycleId, "smp", 1);
    const other = await seedApplication(cycleId, "smp", 2);

    const [match] = await findApplications(db, "SMP-0001");
    const history = await exportHistory(db, match!, STAFF_ID);

    const expected = await rowIdsOf(mine.applicationId);
    expect(expected.size).toBe(17);
    const sections = new Map<string, readonly Record<string, unknown>[]>(
      Object.entries(history.tables),
    );
    for (const [table, ids] of expected) {
      const exported = sections.get(table);
      expect(exported, table).toBeDefined();
      expect(idsIn(exported!, table), table).toEqual(expect.arrayContaining(ids));
    }
    expect(history.tables.application_events.map((event) => event.command)).toEqual([
      "SUBMIT",
      "ADD_NOTE",
    ]);

    const text = JSON.stringify(history);
    const theirs = [...(await rowIdsOf(other.applicationId)).entries()]
      .filter(([table]) => table !== "application_document_requirements")
      .flatMap(([, ids]) => ids);
    expect(theirs.length).toBeGreaterThan(15);
    for (const id of theirs) expect(text).not.toContain(id);
    expect(text).not.toContain(other.tag);
  });

  it("has a section for every table that names an application", async () => {
    const cycleId = await cycle("2027/2028", 1);
    await seedApplication(cycleId, "sma", 1);
    const [match] = await findApplications(db, "SMA-0001");
    const history = await exportHistory(db, match!, STAFF_ID);

    const tables = await db.execute<{ table_name: string }>(sql`
      select table_name from information_schema.columns
      where table_schema = 'public' and column_name = 'application_id'
    `);
    expect(tables.length).toBeGreaterThan(5);
    for (const { table_name } of tables) expect(Object.keys(history.tables)).toContain(table_name);
  });

  it("records the export in the history it exports", async () => {
    const cycleId = await cycle("2027/2028", 1);
    const { applicationId } = await seedApplication(cycleId, "smk", 1);
    const [match] = await findApplications(db, "smk 1");
    const history = await exportHistory(db, match!, STAFF_ID);

    const exported = history.tables.audit_logs.filter((row) => row.action === "history.exported");
    expect(exported).toHaveLength(1);
    expect(exported[0]).toMatchObject({
      actorType: "STAFF",
      actorId: STAFF_ID,
      entityId: applicationId,
    });
  });

  it("knows the person running it only by an active staff email", async () => {
    await db
      .insert(schema.staffLoginEmails)
      .values({ staffId: STAFF_ID, email: "panitia@mbss.sch.id", kind: "INSTITUTIONAL" });

    expect(await findStaffId(db, " Panitia@MBSS.sch.id ")).toBe(STAFF_ID);
    expect(await findStaffId(db, "someone@mbss.sch.id")).toBeUndefined();
    await db
      .update(schema.staffUsers)
      .set({ isActive: false })
      .where(eq(schema.staffUsers.id, STAFF_ID));
    expect(await findStaffId(db, "panitia@mbss.sch.id")).toBeUndefined();
  });

  it("finds a number once per cycle, and nothing for a number that does not exist", async () => {
    const older = await cycle("2026/2027", 400);
    const newer = await cycle("2027/2028", 1);
    await seedApplication(older, "smp", 1);
    await seedApplication(newer, "smp", 1);

    const matches = await findApplications(db, "SMP-0001");
    expect(matches.map((match) => match.cycleName)).toEqual(["2026/2027", "2027/2028"]);
    expect(await findApplications(db, "SMP-0099")).toEqual([]);
    expect(await findApplications(db, "6471012345678901")).toEqual([]);
  });

  it("signs nothing", async () => {
    const cycleId = await cycle("2027/2028", 1);
    await seedApplication(cycleId, "smp", 1);
    const [match] = await findApplications(db, "SMP-0001");
    const text = JSON.stringify(await exportHistory(db, match!, STAFF_ID));

    expect(text).not.toMatch(/X-Amz-|Signature=|https?:\/\/[^"]*\?/i);
    expect(text).toContain("payment-proofs/");
  });
});
