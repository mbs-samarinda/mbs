import {
  COMMAND_PAYLOADS,
  type ApplicantProfileInput,
  type DocumentType,
  type SchoolKey,
} from "@mbs/api-contract";
import { createDatabase, schema, type Database } from "@mbs/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { AlreadyHandledError, ForbiddenError, NotFoundError } from "../../errors.ts";
import { resetTables } from "../../test/reset.ts";
import { submitApplication } from "../application/service.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { createFiles, type Storage } from "../files/service.ts";
import * as document from "./service.ts";

const OUTBOX = { familyAppUrl: "http://localhost:5173" };
const SECRET = "test-secret-that-is-long-enough-to-pass";
const DAY = 86_400_000;

const db: Database = createDatabase(
  process.env.DATABASE_URL ?? "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core",
);

afterAll(() => db.$client.end());

function fakeStorage() {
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
  return { storage, objects };
}

let files: ReturnType<typeof createFiles>;

const staff: StaffContext = {
  id: "00000000-0000-0000-0000-0000000000aa",
  name: "Panitia",
  role: "STAFF",
  schoolKeys: ["smp", "smk", "sma"],
  authUserId: "auth-staff",
};
const otherStaff: StaffContext = { ...staff, schoolKeys: ["sma"] };

function profile(overrides: Partial<ApplicantProfileInput> = {}): ApplicantProfileInput {
  return {
    childFullName: "Aisyah Putri",
    nik: "6472 0101 0101 0001",
    birthDate: "2014-05-01",
    sex: "FEMALE",
    schoolOfOrigin: "SD Negeri 1 Samarinda",
    guardianName: "Budi",
    guardianRelation: "FATHER",
    guardianPhone: "081234567890",
    ...overrides,
  };
}

let cycleId: string;
let schoolIds = new Map<string, string>();

const REQUIRED: DocumentType[] = ["KARTU_KELUARGA", "AKTA_KELAHIRAN"];
const OPTIONAL: DocumentType = "IJAZAH";

beforeEach(async () => {
  await resetTables(db, [
    schema.auditLogs,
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
  const schools = await db.select().from(schema.schools);
  schoolIds = new Map(schools.map((row) => [row.key, row.id]));

  await db.insert(schema.user).values(
    ["family-1", "family-2"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.test`,
      emailVerified: true,
      updatedAt: new Date(),
    })),
  );
  await db.insert(schema.staffUsers).values({ id: staff.id, name: staff.name, role: "STAFF" });
  const [cycle] = await db
    .insert(schema.admissionCycles)
    .values({
      name: "2027/2028",
      registrationOpenAt: new Date(Date.now() - DAY),
      registrationCloseAt: new Date(Date.now() + 30 * DAY),
      resultPublishAt: new Date(Date.now() + 60 * DAY),
      // No fee, so a registration lands straight on DOCUMENTS_DUE.
      defaultFee: 0,
      status: "OPEN",
    })
    .returning();
  cycleId = cycle!.id;

  await db.insert(schema.documentRequirements).values(
    schools.flatMap((school) =>
      [
        ...REQUIRED.map((type) => ({ type, required: true })),
        { type: OPTIONAL, required: false },
      ].map(({ type, required }) => ({
        admissionCycleId: cycleId,
        schoolId: school.id,
        type,
        required,
        stage: "REGISTRATION" as const,
      })),
    ),
  );

  files = createFiles(fakeStorage().storage, SECRET, {
    uploadUrlSeconds: 900,
    downloadUrlSeconds: 300,
  });
});

async function register(options: { userId?: string; schoolKey?: SchoolKey } = {}) {
  const { application } = await submitApplication(
    db,
    {
      cycleId,
      schoolKey: options.schoolKey ?? "smp",
      userId: options.userId ?? "family-1",
      profile: options.userId === "family-2" ? profile({ nik: "6472010101010002" }) : profile(),
      idempotencyKey: crypto.randomUUID(),
    },
    OUTBOX,
  );
  return application;
}

const FILE = { contentType: "image/jpeg" as const, byteSize: 480_000, sha256: "aGFzaA==" };

async function upload(applicationId: string, type: DocumentType, userId = "family-1") {
  const signed = await document.beginDocumentUpload(
    db,
    files,
    { userId },
    { applicationId, type, ...FILE },
  );
  await document.saveDocument(db, files, { userId }, { applicationId, type, token: signed.token });
}

async function pickMode(
  applicationId: string,
  mode: "OFFLINE" | "ONLINE" = "OFFLINE",
  userId = "family-1",
) {
  await document.chooseInterviewMode(
    db,
    { userId },
    { applicationId, mode, idempotencyKey: crypto.randomUUID() },
    {},
    OUTBOX,
  );
}

/** Everything the family has to do before the committee can see the application. */
async function sendEverything(applicationId: string, userId = "family-1") {
  for (const type of REQUIRED) await upload(applicationId, type, userId);
  await pickMode(applicationId, "OFFLINE", userId);
  await document.submitDocuments(
    db,
    { userId },
    { applicationId, idempotencyKey: crypto.randomUUID() },
    {},
    OUTBOX,
  );
}

function page(applicationId: string, userId = "family-1") {
  return document.loadDocumentsPage(db, files, { userId }, applicationId);
}

function stageOf(applicationId: string) {
  return db
    .select({ stage: schema.applications.stage })
    .from(schema.applications)
    .where(eq(schema.applications.id, applicationId))
    .then((rows) => rows[0]!.stage);
}

describe("a family sending documents", () => {
  it("asks for the list the application was created with", async () => {
    const application = await register();

    const { documents } = await page(application.id);

    expect(documents.map((row) => row.type)).toEqual([...REQUIRED, OPTIONAL]);
    expect(documents.every((row) => row.state === "MISSING")).toBe(true);
  });

  it("keeps asking for its original list after the cycle's changes", async () => {
    const application = await register();
    await db
      .delete(schema.documentRequirements)
      .where(
        and(
          eq(schema.documentRequirements.admissionCycleId, cycleId),
          eq(schema.documentRequirements.schoolId, schoolIds.get("smp")!),
        ),
      );

    const { documents } = await page(application.id);

    expect(documents.map((row) => row.type)).toEqual([...REQUIRED, OPTIONAL]);
  });

  it("refuses another family's application as if it were not there", async () => {
    const application = await register();

    await expect(page(application.id, "family-2")).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      document.beginDocumentUpload(
        db,
        files,
        { userId: "family-2" },
        { applicationId: application.id, type: REQUIRED[0]!, ...FILE },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses a document that is over the cap", async () => {
    const application = await register();

    await expect(
      document.beginDocumentUpload(
        db,
        files,
        { userId: "family-1" },
        { applicationId: application.id, type: REQUIRED[0]!, ...FILE, byteSize: 21 * 1024 * 1024 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("saves an upload without moving the application", async () => {
    const application = await register();

    await upload(application.id, REQUIRED[0]!);

    expect(await stageOf(application.id)).toBe("DOCUMENTS_DUE");
    const { documents } = await page(application.id);
    expect(documents[0]).toMatchObject({ state: "SAVED", attempt: 1 });
    const stored = await db.select().from(schema.files);
    expect(stored[0]!.objectKey).toMatch(/^application-documents\//);
  });

  it("saves one document when the same upload is sent twice", async () => {
    const application = await register();
    const signed = await document.beginDocumentUpload(
      db,
      files,
      { userId: "family-1" },
      { applicationId: application.id, type: REQUIRED[0]!, ...FILE },
    );
    const send = () =>
      document.saveDocument(
        db,
        files,
        { userId: "family-1" },
        { applicationId: application.id, type: REQUIRED[0]!, token: signed.token },
      );

    await send();
    await send();

    expect(await db.select().from(schema.applicationDocuments)).toHaveLength(1);
  });

  it("refuses to submit while a required document is missing", async () => {
    const application = await register();
    await upload(application.id, REQUIRED[0]!);
    await pickMode(application.id);

    await expect(
      document.submitDocuments(
        db,
        { userId: "family-1" },
        { applicationId: application.id, idempotencyKey: crypto.randomUUID() },
        {},
        OUTBOX,
      ),
    ).rejects.toMatchObject({ code: "INCOMPLETE", data: { missing: [REQUIRED[1]] } });
    expect(await stageOf(application.id)).toBe("DOCUMENTS_DUE");
  });

  it("refuses to submit before the family picks a way to be interviewed", async () => {
    const application = await register();
    for (const type of REQUIRED) await upload(application.id, type);

    await expect(
      document.submitDocuments(
        db,
        { userId: "family-1" },
        { applicationId: application.id, idempotencyKey: crypto.randomUUID() },
        {},
        OUTBOX,
      ),
    ).rejects.toMatchObject({ code: "INCOMPLETE", data: { modeMissing: true } });
  });

  it("records every change of interview mode as its own event", async () => {
    const application = await register();
    await pickMode(application.id, "ONLINE");
    await pickMode(application.id, "OFFLINE");

    const events = await db
      .select()
      .from(schema.applicationEvents)
      .where(eq(schema.applicationEvents.applicationId, application.id));
    const modes = events.filter((event) => event.command === "CHANGE_INTERVIEW_MODE");
    expect(modes).toHaveLength(2);
    expect((await page(application.id)).interviewMode).toBe("OFFLINE");
  });

  it("hands the application over once everything required is there", async () => {
    const application = await register();

    await sendEverything(application.id);

    expect(await stageOf(application.id)).toBe("DOCUMENTS_REVIEW");
    const { documents } = await page(application.id);
    expect(documents.filter((row) => row.required).every((row) => row.state === "SENT")).toBe(true);
  });

  it("refuses an upload once the application has left the family's hands", async () => {
    const application = await register();
    await sendEverything(application.id);

    await expect(
      document.beginDocumentUpload(
        db,
        files,
        { userId: "family-1" },
        { applicationId: application.id, type: OPTIONAL, ...FILE },
      ),
    ).rejects.toBeInstanceOf(AlreadyHandledError);
  });

  it("never marks a document verified by uploading it", async () => {
    const application = await register();

    await sendEverything(application.id);

    expect(await db.select().from(schema.documentReviews)).toEqual([]);
    const { documents } = await page(application.id);
    expect(documents.some((row) => row.state === "VERIFIED")).toBe(false);
  });
});

async function review(applicationId: string) {
  return document.openApplicationDocuments(db, files, staff, applicationId, {});
}

describe("the committee checking documents", () => {
  it("lists what is waiting, oldest first, and opens it", async () => {
    const application = await register();
    await sendEverything(application.id);

    const queue = await document.listDocumentQueue(db, staff, { page: 1 });
    expect(queue.total).toBe(1);
    expect(queue.rows[0]).toMatchObject({
      applicationId: application.id,
      stage: "DOCUMENTS_REVIEW",
      documentCount: REQUIRED.length,
    });

    const open = await review(application.id);
    expect(open.documents.map((row) => row.type)).toEqual(REQUIRED);
    expect(open.documents.every((row) => row.decision === null)).toBe(true);
  });

  it("hides an application outside the staff member's schools", async () => {
    const application = await register();
    await sendEverything(application.id);

    expect((await document.listDocumentQueue(db, otherStaff, { page: 1 })).total).toBe(0);
    await expect(
      document.openApplicationDocuments(db, files, otherStaff, application.id, {}),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("sends the application back when any document needs a fix", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);

    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: [
          {
            documentId: open.documents[0]!.documentId,
            decision: "NEEDS_FIX",
            reason: "Terpotong.",
          },
          { documentId: open.documents[1]!.documentId, decision: "VERIFIED" },
        ],
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    expect(await stageOf(application.id)).toBe("DOCUMENTS_DUE");
    const { documents } = await page(application.id);
    expect(documents[0]).toMatchObject({ state: "NEEDS_FIX", reason: "Terpotong." });
    expect(documents[1]!.state).toBe("VERIFIED");
  });

  it("opens only the documents it asked about", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);
    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: [
          {
            documentId: open.documents[0]!.documentId,
            decision: "NEEDS_FIX",
            reason: "Terpotong.",
          },
          { documentId: open.documents[1]!.documentId, decision: "VERIFIED" },
        ],
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    await expect(
      document.beginDocumentUpload(
        db,
        files,
        { userId: "family-1" },
        { applicationId: application.id, type: REQUIRED[1]!, ...FILE },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await upload(application.id, REQUIRED[0]!);
  });

  it("stays a fix round after the family re-uploads", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);
    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: [
          {
            documentId: open.documents[0]!.documentId,
            decision: "NEEDS_FIX",
            reason: "Terpotong.",
          },
          { documentId: open.documents[1]!.documentId, decision: "VERIFIED" },
        ],
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );
    await upload(application.id, REQUIRED[0]!);

    const { documents } = await page(application.id);
    expect(documents.filter((row) => row.reopened).map((row) => row.type)).toEqual([REQUIRED[0]]);
    // The verified one is still closed, so it cannot be swapped after the fix.
    await expect(
      document.beginDocumentUpload(
        db,
        files,
        { userId: "family-1" },
        { applicationId: application.id, type: REQUIRED[1]!, ...FILE },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("keeps both uploads, and the fix request stays on the first", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);
    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: [
          {
            documentId: open.documents[0]!.documentId,
            decision: "NEEDS_FIX",
            reason: "Terpotong.",
          },
          { documentId: open.documents[1]!.documentId, decision: "VERIFIED" },
        ],
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    await upload(application.id, REQUIRED[0]!);
    await document.submitDocuments(
      db,
      { userId: "family-1" },
      { applicationId: application.id, idempotencyKey: crypto.randomUUID() },
      {},
      OUTBOX,
    );

    const again = await review(application.id);
    const kartu = again.documents.find((row) => row.type === REQUIRED[0])!;
    expect(kartu).toMatchObject({
      attempt: 2,
      decision: null,
      previous: { attempt: 1, reason: "Terpotong." },
    });
    expect(kartu.documentId).not.toBe(open.documents[0]!.documentId);
    // The already-verified one keeps its decision, so it is not marked twice.
    expect(again.documents.find((row) => row.type === REQUIRED[1])!.decision).toBe("VERIFIED");
  });

  it("stays a fix round however many times the family replaces the file", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);
    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: [
          {
            documentId: open.documents[0]!.documentId,
            decision: "NEEDS_FIX",
            reason: "Terpotong.",
          },
          { documentId: open.documents[1]!.documentId, decision: "VERIFIED" },
        ],
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    await upload(application.id, REQUIRED[0]!);
    await upload(application.id, REQUIRED[0]!);

    const { documents } = await page(application.id);
    expect(documents.filter((row) => row.reopened).map((row) => row.type)).toEqual([REQUIRED[0]]);
    expect(documents[0]!.previous).toMatchObject({ attempt: 1, reason: "Terpotong." });
    await expect(
      document.beginDocumentUpload(
        db,
        files,
        { userId: "family-1" },
        { applicationId: application.id, type: REQUIRED[1]!, ...FILE },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("fits several long fix reasons into the one note the family is sent", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);
    const long = "Berkasnya buram. ".repeat(120).slice(0, 2000);

    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: open.documents.map((row) => ({
          documentId: row.documentId,
          decision: "NEEDS_FIX" as const,
          reason: long,
        })),
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    const [event] = await db
      .select()
      .from(schema.applicationEvents)
      .where(eq(schema.applicationEvents.command, "REQUEST_DOCUMENT_FIX"));
    const reason = COMMAND_PAYLOADS.REQUEST_DOCUMENT_FIX.parse(event!.payload).reason;
    expect(reason.length).toBeLessThanOrEqual(2000);
    expect(reason.startsWith("Kartu Keluarga: ")).toBe(true);
  });

  it("refuses a result that leaves a waiting document undecided", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);

    await expect(
      document.sendDocumentResult(
        db,
        staff,
        {
          applicationId: application.id,
          marks: [{ documentId: open.documents[0]!.documentId, decision: "VERIFIED" }],
          idempotencyKey: crypto.randomUUID(),
        },
        {},
        OUTBOX,
      ),
    ).rejects.toBeInstanceOf(AlreadyHandledError);
    expect(await stageOf(application.id)).toBe("DOCUMENTS_REVIEW");
  });

  it("records no view for an application the desk may not open", async () => {
    const application = await register();

    await expect(
      document.openApplicationDocuments(db, files, staff, application.id, {}),
    ).rejects.toBeInstanceOf(AlreadyHandledError);
    const views = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, "file.viewed"));
    expect(views).toEqual([]);
  });

  it("moves to screening when every document is sesuai", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);

    await document.sendDocumentResult(
      db,
      staff,
      {
        applicationId: application.id,
        marks: open.documents.map((row) => ({
          documentId: row.documentId,
          decision: "VERIFIED" as const,
        })),
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    expect(await stageOf(application.id)).toBe("SCREENING");
    expect((await document.listDocumentQueue(db, staff, { page: 1 })).rows[0]!.stage).toBe(
      "SCREENING",
    );
  });

  it("refuses a second result for the same sitting", async () => {
    const application = await register();
    await sendEverything(application.id);
    const open = await review(application.id);
    const marks = open.documents.map((row) => ({
      documentId: row.documentId,
      decision: "VERIFIED" as const,
    }));
    const send = () =>
      document.sendDocumentResult(
        db,
        staff,
        { applicationId: application.id, marks, idempotencyKey: crypto.randomUUID() },
        {},
        OUTBOX,
      );
    await send();

    await expect(send()).rejects.toBeInstanceOf(AlreadyHandledError);
  });

  it("passes a screened application to interview, or stops it with a reason", async () => {
    const pass = await register();
    const stop = await register({ userId: "family-2" });
    for (const [application, userId] of [
      [pass, "family-1"],
      [stop, "family-2"],
    ] as const) {
      await sendEverything(application.id, userId);
      const open = await review(application.id);
      await document.sendDocumentResult(
        db,
        staff,
        {
          applicationId: application.id,
          marks: open.documents.map((row) => ({
            documentId: row.documentId,
            decision: "VERIFIED" as const,
          })),
          idempotencyKey: crypto.randomUUID(),
        },
        {},
        OUTBOX,
      );
    }

    await document.screenApplication(
      db,
      staff,
      { applicationId: pass.id, decision: "ADVANCE", idempotencyKey: crypto.randomUUID() },
      {},
      OUTBOX,
    );
    await document.screenApplication(
      db,
      staff,
      {
        applicationId: stop.id,
        decision: "STOP",
        reason: "Kursinya sudah penuh.",
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

    expect(await stageOf(pass.id)).toBe("INTERVIEW_PENDING");
    expect(await stageOf(stop.id)).toBe("NOT_ADVANCED");
    expect((await document.listDocumentQueue(db, staff, { page: 1 })).total).toBe(0);
  });
});
