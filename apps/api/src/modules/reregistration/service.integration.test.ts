import { createDatabase, schema, type Database } from "@mbs/db";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  AgreementChangedError,
  AlreadyHandledError,
  NotFoundError,
  UnfinishedApplicationsError,
} from "../../errors.ts";
import { resetTables } from "../../test/reset.ts";
import { setAdmissionCycleStatus } from "../admission/service.ts";
import {
  applyCommand,
  loadFamilyApplication,
  submitApplication,
  withdraw,
} from "../application/service.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { decide } from "../decision/service.ts";
import * as document from "../document/service.ts";
import { createFiles, type Storage } from "../files/service.ts";
import * as payment from "../payment/service.ts";
import * as reregistration from "./service.ts";

const OUTBOX = { familyAppUrl: "http://localhost:5173" };
const SECRET = "test-secret-that-is-long-enough-to-pass";
const DAY = 86_400_000;
const FEE = 2_500_000;
const WELCOME = "Masuk asrama 12 Juli 2027.";

const db: Database = createDatabase(
  process.env.DATABASE_URL ?? "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core",
);

afterAll(() => db.$client.end());

const staff: StaffContext = {
  id: "00000000-0000-0000-0000-0000000000aa",
  name: "Fitri Handayani",
  role: "STAFF",
  schoolKeys: ["smp", "smk", "sma"],
  authUserId: "auth-staff",
};

const objects = new Map<string, number>();
const storage: Storage = {
  signUpload: async ({ key, byteSize }) => {
    objects.set(key, byteSize);
    return `https://bucket.test/${key}?signed`;
  },
  signDownload: async ({ key }) => `https://bucket.test/${key}?get`,
  head: async (key) => {
    const byteSize = objects.get(key);
    return byteSize === undefined ? null : { byteSize };
  },
};
const files = createFiles(storage, SECRET, { uploadUrlSeconds: 900, downloadUrlSeconds: 300 });
const FILE = { contentType: "image/jpeg" as const, byteSize: 480_000, sha256: "aGFzaA==" };

let cycleId: string;
let smpId: string;
let children = 0;

beforeEach(async () => {
  await resetTables(db, [
    schema.auditLogs,
    schema.agreementAcceptances,
    schema.schoolAgreementVersions,
    schema.notificationAttempts,
    schema.notifications,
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
    schema.documentRequirements,
    schema.schoolAdmissionSettings,
    schema.admissionCycles,
    schema.staffUsers,
    schema.user,
  ]);
  await db
    .insert(schema.schools)
    .values([{ key: "smp" }, { key: "smk" }, { key: "sma" }])
    .onConflictDoNothing();
  await db.insert(schema.staffUsers).values({ id: staff.id, name: staff.name, role: "STAFF" });
  const [cycle] = await db
    .insert(schema.admissionCycles)
    .values({
      name: "2027/2028",
      registrationOpenAt: new Date(Date.now() - DAY),
      registrationCloseAt: new Date(Date.now() + 30 * DAY),
      resultPublishAt: new Date(Date.now() - 60_000),
      defaultFee: 0,
      bankName: "Bank Kaltimtara",
      bankAccountNumber: "0051234567",
      bankAccountHolder: "Yayasan Madina",
      status: "OPEN",
    })
    .returning();
  cycleId = cycle!.id;
  const [smp] = await db.select().from(schema.schools).where(eq(schema.schools.key, "smp"));
  smpId = smp!.id;
  await db.insert(schema.schoolAdmissionSettings).values({
    admissionCycleId: cycleId,
    schoolId: smpId,
    reregistrationFee: FEE,
    enrolledInstructions: WELCOME,
  });
  await db.insert(schema.documentRequirements).values({
    admissionCycleId: cycleId,
    schoolId: smpId,
    type: "IJAZAH",
    required: true,
    stage: "REREGISTRATION",
  });
  await saveAgreement("Ketentuan versi pertama.");
});

async function saveAgreement(body: string) {
  const [{ version } = { version: 0 }] = await db
    .select({ version: schema.schoolAgreementVersions.version })
    .from(schema.schoolAgreementVersions)
    .where(eq(schema.schoolAgreementVersions.schoolId, smpId));
  const [row] = await db
    .insert(schema.schoolAgreementVersions)
    .values({ schoolId: smpId, version: version + 1, body, createdByStaffId: staff.id })
    .returning();
  return row!;
}

/** A child at SMP whose acceptance has just been published. */
async function accepted() {
  children += 1;
  const userId = `family-${children}`;
  await db.insert(schema.user).values({
    id: userId,
    name: userId,
    email: `${userId}@example.test`,
    emailVerified: true,
    updatedAt: new Date(),
  });
  const { application } = await submitApplication(
    db,
    {
      cycleId,
      schoolKey: "smp",
      userId,
      profile: {
        childFullName: `=Anak ${children}`,
        nik: String(6_472_010_101_000_000 + children),
        birthDate: "2014-05-01",
        sex: "FEMALE",
        schoolOfOrigin: "SD Negeri 1, Samarinda",
        guardianName: "Siti Rahmawati",
        guardianRelation: "MOTHER",
        guardianPhone: "081234567890",
      },
      idempotencyKey: crypto.randomUUID(),
    },
    OUTBOX,
  );
  const family = { type: "FAMILY", userId } as const;
  const committee = { type: "STAFF", staff } as const;
  const steps = [
    [family, "SUBMIT_DOCUMENTS"],
    [committee, "VERIFY_DOCUMENTS"],
    [committee, "ADVANCE_TO_INTERVIEW"],
    [committee, "SCHEDULE_INTERVIEW"],
    [committee, "RECORD_ATTENDED"],
  ] as const;
  for (const [index, [actor, command]] of steps.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop
    await applyCommand(
      db,
      {
        applicationId: application.id,
        actor,
        command,
        payload: { payloadVersion: 1 },
        expectedSeq: index + 1,
        idempotencyKey: null,
      },
      OUTBOX,
    );
  }
  const { published } = await decide(
    db,
    staff,
    {
      applicationId: application.id,
      decision: "ACCEPTED",
      replaces: null,
      publishNow: true,
      idempotencyKey: crypto.randomUUID(),
    },
    {},
    OUTBOX,
  );
  expect(published).toBe(true);
  return { applicationId: application.id, family: { userId } };
}

type Child = Awaited<ReturnType<typeof accepted>>;

async function pay({ applicationId, family }: Child) {
  const signed = await payment.beginProofUpload(db, files, family, { applicationId, ...FILE });
  await payment.sendProof(
    db,
    files,
    family,
    { applicationId, token: signed.token, idempotencyKey: crypto.randomUUID() },
    {},
    OUTBOX,
  );
  const [proof] = await db
    .select({ id: schema.payments.id })
    .from(schema.payments)
    .where(
      and(
        eq(schema.payments.applicationId, applicationId),
        eq(schema.payments.purpose, "REREGISTRATION"),
      ),
    )
    .orderBy(desc(schema.payments.createdAt));
  return proof!.id;
}

async function checkProof(paymentId: string, decision: "APPROVED" | "REJECTED") {
  await payment.decideProof(
    db,
    staff,
    {
      paymentId,
      decision,
      ...(decision === "REJECTED" ? { reason: "Nominal kurang." } : {}),
      idempotencyKey: crypto.randomUUID(),
    },
    {},
    OUTBOX,
  );
}

async function sendDocuments({ applicationId, family }: Child) {
  const signed = await document.beginDocumentUpload(db, files, family, {
    applicationId,
    type: "IJAZAH",
    ...FILE,
  });
  await document.saveDocument(db, files, family, {
    applicationId,
    type: "IJAZAH",
    token: signed.token,
  });
  await document.submitDocuments(
    db,
    family,
    { applicationId, idempotencyKey: crypto.randomUUID() },
    {},
    OUTBOX,
  );
}

async function verifyDocuments(applicationId: string) {
  const opened = await document.openApplicationDocuments(db, files, staff, applicationId, {});
  await document.sendDocumentResult(
    db,
    staff,
    {
      applicationId,
      marks: opened.documents.map((one) => ({ documentId: one.documentId, decision: "VERIFIED" })),
      idempotencyKey: crypto.randomUUID(),
    },
    {},
    OUTBOX,
  );
}

async function agree({ applicationId, family }: Child, typedName = "Siti Rahmawati") {
  const page = await reregistration.loadAgreementPage(db, family, applicationId);
  await reregistration.acceptAgreement(
    db,
    family,
    {
      applicationId,
      agreementVersionId: page.agreement!.id,
      typedName,
      idempotencyKey: crypto.randomUUID(),
    },
    { ipAddress: "203.0.113.7", userAgent: "Chrome di Android" },
    OUTBOX,
  );
}

const enroll = (applicationIds: string[]) =>
  reregistration.enroll(
    db,
    staff,
    { applicationIds, idempotencyKey: crypto.randomUUID() },
    {},
    OUTBOX,
  );

async function stageOf(applicationId: string) {
  const [row] = await db
    .select({ stage: schema.applications.stage })
    .from(schema.applications)
    .where(eq(schema.applications.id, applicationId));
  return row!.stage;
}

describe("publishing an acceptance", () => {
  it("copies the registrasi ulang fee and documents, so a later change does not move them", async () => {
    const child = await accepted();
    await db
      .update(schema.schoolAdmissionSettings)
      .set({ reregistrationFee: 9_000_000 })
      .where(eq(schema.schoolAdmissionSettings.schoolId, smpId));
    await db.insert(schema.documentRequirements).values({
      admissionCycleId: cycleId,
      schoolId: smpId,
      type: "KARTU_KELUARGA",
      required: true,
      stage: "REREGISTRATION",
    });

    const { reregistration: shown } = await loadFamilyApplication(
      db,
      child.family,
      child.applicationId,
    );
    expect(shown).toMatchObject({
      fee: FEE,
      documentsRequired: 1,
      parts: { PAYMENT: "DUE", DOCUMENTS: "DUE", AGREEMENT: "DUE" },
    });
    const page = await payment.loadPaymentPage(db, files, child.family, child.applicationId);
    expect(page).toMatchObject({ purpose: "REREGISTRATION", amountDue: FEE, canSend: true });
  });
});

describe("a fee the school sets after publishing", () => {
  it("reaches the family, while other schools have fees of their own", async () => {
    const [smk] = await db.select().from(schema.schools).where(eq(schema.schools.key, "smk"));
    await db
      .insert(schema.schoolAdmissionSettings)
      .values({ admissionCycleId: cycleId, schoolId: smk!.id, reregistrationFee: 1_000_000 });
    await db
      .update(schema.schoolAdmissionSettings)
      .set({ reregistrationFee: null })
      .where(eq(schema.schoolAdmissionSettings.schoolId, smpId));
    const child = await accepted();
    const before = await payment.loadPaymentPage(db, files, child.family, child.applicationId);
    expect(before).toMatchObject({ amountDue: null, canSend: false });

    await db
      .update(schema.schoolAdmissionSettings)
      .set({ reregistrationFee: FEE })
      .where(eq(schema.schoolAdmissionSettings.schoolId, smpId));

    const after = await payment.loadPaymentPage(db, files, child.family, child.applicationId);
    expect(after).toMatchObject({ amountDue: FEE, canSend: true });
  });
});

describe("a school that asks no documents it requires", () => {
  it("counts the documents part as done, so nobody is left checking an empty send", async () => {
    await db
      .update(schema.documentRequirements)
      .set({ required: false })
      .where(eq(schema.documentRequirements.stage, "REREGISTRATION"));
    const child = await accepted();
    const { reregistration: shown } = await loadFamilyApplication(
      db,
      child.family,
      child.applicationId,
    );
    expect(shown?.parts.DOCUMENTS).toBe("DONE");
  });
});

async function listDocument(type: "IJAZAH" | "KARTU_KELUARGA") {
  await db.insert(schema.documentRequirements).values({
    admissionCycleId: cycleId,
    schoolId: smpId,
    type,
    required: true,
    stage: "REREGISTRATION",
  });
}

async function documentsPart(child: Child) {
  const { reregistration: shown } = await loadFamilyApplication(
    db,
    child.family,
    child.applicationId,
  );
  return shown?.parts.DOCUMENTS;
}

describe("documents a school sets after publishing", () => {
  beforeEach(() =>
    db
      .delete(schema.documentRequirements)
      .where(eq(schema.documentRequirements.stage, "REREGISTRATION")),
  );

  it("wait on the school while none are listed, and hold enrolling back", async () => {
    const child = await accepted();
    await agree(child);
    await checkProof(await pay(child), "APPROVED");
    expect(await documentsPart(child)).toBe("UNAVAILABLE");
    expect((await enroll([child.applicationId])).refused).toEqual([child.applicationId]);

    await listDocument("IJAZAH");
    const { reregistration: shown } = await loadFamilyApplication(
      db,
      child.family,
      child.applicationId,
    );
    expect(shown).toMatchObject({ documentsRequired: 1, parts: { DOCUMENTS: "DUE" } });
    expect((await enroll([child.applicationId])).refused).toEqual([child.applicationId]);
    await sendDocuments(child);
    await verifyDocuments(child.applicationId);
    expect((await enroll([child.applicationId])).enrolled).toEqual([child.applicationId]);
  });

  it("go back to a family for one listed after it sent, instead of counting as checked", async () => {
    const child = await accepted();
    await listDocument("IJAZAH");
    await sendDocuments(child);
    await listDocument("KARTU_KELUARGA");

    await verifyDocuments(child.applicationId);

    expect(await documentsPart(child)).toBe("RETURNED");
    const [event] = await db
      .select({ payload: schema.applicationEvents.payload })
      .from(schema.applicationEvents)
      .where(eq(schema.applicationEvents.command, "REQUEST_REREGISTRATION_FIX"));
    expect(event?.payload).toMatchObject({ reason: expect.stringContaining("Kartu Keluarga") });
  });
});

describe("archiving the cycle", () => {
  it("waits until every application in it has finished", async () => {
    const child = await accepted();
    await setAdmissionCycleStatus(db, staff, { cycleId, status: "CLOSED" });
    await expect(
      setAdmissionCycleStatus(db, staff, { cycleId, status: "ARCHIVED" }),
    ).rejects.toBeInstanceOf(UnfinishedApplicationsError);

    await withdraw(
      db,
      child.family,
      { applicationId: child.applicationId, idempotencyKey: crypto.randomUUID() },
      {},
      OUTBOX,
    );
    await expect(
      setAdmissionCycleStatus(db, staff, { cycleId, status: "ARCHIVED" }),
    ).resolves.toMatchObject({ status: "ARCHIVED" });
  });
});

describe("enrolling", () => {
  it("is refused until all three parts are done, in any order", async () => {
    const child = await accepted();

    expect(await enroll([child.applicationId])).toEqual({
      enrolled: [],
      refused: [child.applicationId],
    });
    await agree(child);
    await sendDocuments(child);
    await verifyDocuments(child.applicationId);
    expect((await enroll([child.applicationId])).refused).toEqual([child.applicationId]);

    const proof = await pay(child);
    expect((await enroll([child.applicationId])).refused).toEqual([child.applicationId]);
    await checkProof(proof, "APPROVED");

    expect(await enroll([child.applicationId])).toEqual({
      enrolled: [child.applicationId],
      refused: [],
    });
    expect(await stageOf(child.applicationId)).toBe("ENROLLED");

    const family = await loadFamilyApplication(db, child.family, child.applicationId);
    expect(family.schoolMessage).toBe(WELCOME);
    const [email] = await db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.templateKey, "enrolled"));
    expect(email?.bodyText).toContain(WELCOME);
  });

  it("enrolls the ready ones of a batch and names the rest", async () => {
    const ready = await accepted();
    const waiting = await accepted();
    await agree(ready);
    await sendDocuments(ready);
    await verifyDocuments(ready.applicationId);
    await checkProof(await pay(ready), "APPROVED");

    expect(await enroll([ready.applicationId, waiting.applicationId])).toEqual({
      enrolled: [ready.applicationId],
      refused: [waiting.applicationId],
    });
    const board = await reregistration.loadBoard(db, staff);
    expect(board.schools.find((one) => one.schoolKey === "smp")).toEqual({
      schoolKey: "smp",
      accepted: 2,
      enrolled: 1,
      ready: 0,
    });
  });

  it("keeps a part from moving out of turn", async () => {
    const child = await accepted();
    await pay(child);
    await expect(
      payment.beginProofUpload(db, files, child.family, {
        applicationId: child.applicationId,
        ...FILE,
      }),
    ).rejects.toBeInstanceOf(AlreadyHandledError);
    await agree(child);
    await expect(agree(child)).rejects.toBeInstanceOf(AlreadyHandledError);
  });
});

describe("a child carried from an earlier cycle", () => {
  async function ready() {
    const child = await accepted();
    await agree(child);
    await sendDocuments(child);
    await verifyDocuments(child.applicationId);
    await checkProof(await pay(child), "APPROVED");
    return child;
  }

  it("stays on the board and the enrolled list when enrolled after the new cycle opened, even before its registration date", async () => {
    const before = await ready();
    const after = await ready();
    await enroll([before.applicationId]);
    await db
      .update(schema.applications)
      .set({ stageChangedAt: new Date(Date.now() - 2 * DAY) })
      .where(eq(schema.applications.id, before.applicationId));
    await db
      .update(schema.admissionCycles)
      .set({ status: "CLOSED" })
      .where(eq(schema.admissionCycles.id, cycleId));
    const [next] = await db
      .insert(schema.admissionCycles)
      .values({
        name: "2028/2029",
        registrationOpenAt: new Date(Date.now() + 7 * DAY),
        registrationCloseAt: new Date(Date.now() + 30 * DAY),
        resultPublishAt: new Date(Date.now() + 60 * DAY),
        defaultFee: 0,
        status: "OPEN",
      })
      .returning();
    await db.insert(schema.auditLogs).values({
      actorType: "STAFF",
      actorId: staff.id,
      action: "cycle.setStatus",
      entityType: "admission_cycles",
      entityId: next!.id,
      createdAt: new Date(Date.now() - DAY),
    });

    expect((await enroll([after.applicationId])).enrolled).toEqual([after.applicationId]);

    const board = await reregistration.loadBoard(db, staff);
    expect(board.rows.map((row) => row.applicationId)).toEqual([after.applicationId]);
    expect(board.rows[0]).toMatchObject({ pastCycle: "2027/2028" });
    const exported = await reregistration.exportEnrolled(db, staff, { schoolKey: "smp" }, {});
    expect(exported.rows).toBe(1);
  });
});

describe("the second payment", () => {
  it("keeps a rejected proof beside the one sent again", async () => {
    const child = await accepted();
    await checkProof(await pay(child), "REJECTED");
    const again = await pay(child);
    await checkProof(again, "APPROVED");

    const page = await payment.loadPaymentPage(db, files, child.family, child.applicationId);
    expect(page.attempts.map((attempt) => attempt.decision)).toEqual(["APPROVED", "REJECTED"]);
    const queue = await payment.listProofQueue(db, staff, { page: 1 });
    expect(queue.total).toBe(0);
  });

  it("waits on the payment desk, marked as registrasi ulang", async () => {
    const child = await accepted();
    const proof = await pay(child);
    const queue = await payment.listProofQueue(db, staff, { page: 1 });
    expect(queue.rows).toMatchObject([
      { paymentId: proof, purpose: "REREGISTRATION", amountDue: FEE },
    ]);
  });
});

describe("the agreement", () => {
  it("points an acceptance at the version shown, and keeps that version's text", async () => {
    const child = await accepted();
    await agree(child);
    await saveAgreement("Ketentuan versi kedua.");

    const page = await reregistration.loadAgreementPage(db, child.family, child.applicationId);
    expect(page.agreement).toMatchObject({ version: 2, body: "Ketentuan versi kedua." });
    expect(page.accepted).toMatchObject({
      version: 1,
      body: "Ketentuan versi pertama.",
      typedName: "Siti Rahmawati",
    });
    const [row] = await db.select().from(schema.agreementAcceptances);
    expect(row).toMatchObject({
      userId: child.family.userId,
      ipAddress: "203.0.113.7",
      userAgent: "Chrome di Android",
    });
    const [event] = await db
      .select()
      .from(schema.applicationEvents)
      .where(eq(schema.applicationEvents.command, "ACCEPT_AGREEMENT"));
    expect(event?.payload).toMatchObject({ acceptanceId: row!.id, version: 1 });
  });

  it("refuses a version that is no longer the newest", async () => {
    const child = await accepted();
    const shown = await reregistration.loadAgreementPage(db, child.family, child.applicationId);
    await saveAgreement("Ketentuan versi kedua.");
    await expect(
      reregistration.acceptAgreement(
        db,
        child.family,
        {
          applicationId: child.applicationId,
          agreementVersionId: shown.agreement!.id,
          typedName: "Siti",
          idempotencyKey: crypto.randomUUID(),
        },
        {},
        OUTBOX,
      ),
    ).rejects.toBeInstanceOf(AgreementChangedError);
    expect(await db.select().from(schema.agreementAcceptances)).toEqual([]);
  });

  it("is not found for a family whose child was not accepted", async () => {
    await db.insert(schema.user).values({
      id: "family-early",
      name: "early",
      email: "early@example.test",
      emailVerified: true,
      updatedAt: new Date(),
    });
    const { application } = await submitApplication(
      db,
      {
        cycleId,
        schoolKey: "smp",
        userId: "family-early",
        profile: {
          childFullName: "Raka",
          nik: "6472010101099999",
          birthDate: "2014-05-01",
          sex: "MALE",
          schoolOfOrigin: "SD 1",
          guardianName: "Hendra",
          guardianRelation: "FATHER",
          guardianPhone: "081234567891",
        },
        idempotencyKey: crypto.randomUUID(),
      },
      OUTBOX,
    );
    await expect(
      reregistration.loadAgreementPage(db, { userId: "family-early" }, application.id),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("withdrawing", () => {
  it("ends an accepted application, and the history says the family did it", async () => {
    const child = await accepted();
    await withdraw(
      db,
      child.family,
      { applicationId: child.applicationId, idempotencyKey: crypto.randomUUID() },
      {},
      OUTBOX,
    );
    expect(await stageOf(child.applicationId)).toBe("WITHDRAWN");
    const [event] = await db
      .select()
      .from(schema.applicationEvents)
      .where(eq(schema.applicationEvents.command, "WITHDRAW"));
    expect(event).toMatchObject({ actorType: "FAMILY", actorId: child.family.userId });
  });
});

describe("the enrolled list", () => {
  it("opens as UTF-8 in a spreadsheet, keeps numbers as text, and is audited", async () => {
    const child = await accepted();
    await agree(child);
    await sendDocuments(child);
    await verifyDocuments(child.applicationId);
    await checkProof(await pay(child), "APPROVED");
    await enroll([child.applicationId]);

    const exported = await reregistration.exportEnrolled(db, staff, { schoolKey: "smp" }, {});
    expect(exported.csv.startsWith("﻿Nomor pendaftaran,")).toBe(true);
    expect(exported.rows).toBe(1);
    const [, line] = exported.csv.slice(1).split("\r\n");
    expect(line).toContain("'=Anak");
    expect(line).toContain('"SD Negeri 1, Samarinda"');
    expect(line).toContain("6472 0101 0100 0");
    expect(line).toContain("0812 3456 7890");
    expect(line).toContain("Ibu");

    const audits = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, "enrolled.exported"));
    expect(audits).toMatchObject([
      {
        entityId: "smp",
        metadata: { filter: { schoolKey: "smp", stage: "ENROLLED" }, rows: 1 },
      },
    ]);
  });
});
