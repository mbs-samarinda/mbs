import type { Decision } from "@mbs/api-contract";
import { createDatabase, schema, type Database } from "@mbs/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  AlreadyHandledError,
  ConflictError,
  ForbiddenError,
  InThePastError,
  NotFoundError,
  PublishedError,
  PublishTimePassedError,
} from "../../errors.ts";
import { resetTables } from "../../test/reset.ts";
import { saveCycleSection } from "../admission/service.ts";
import { applyCommand, loadFamilyApplication, submitApplication } from "../application/service.ts";
import { checkStatus } from "../application/status-check.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { createFakeMailer } from "../notification/email.ts";
import { createNotificationWorker } from "../notification/worker.ts";
import { createResultPublisher, decide, listDecisionBoard, openDecision } from "./service.ts";

const OUTBOX = { familyAppUrl: "http://localhost:5173" };
const DAY = 86_400_000;
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core";
const db: Database = createDatabase(databaseUrl);
const log = Fastify({ logger: false }).log;

afterAll(() => db.$client.end());

const staff: StaffContext = {
  id: "00000000-0000-0000-0000-0000000000aa",
  name: "Fitri Handayani",
  role: "STAFF",
  schoolKeys: ["smp", "smk", "sma"],
  authUserId: "auth-staff",
};
const principal: StaffContext = { ...staff, role: "PRINCIPAL" };

const ACCEPTED_TEXT = "Daftar ulang dibuka 16 Desember.";

let cycleId: string;
let children = 0;

beforeEach(async () => {
  await resetTables(db, [
    schema.auditLogs,
    schema.statusCheckTries,
    schema.notificationAttempts,
    schema.notifications,
    schema.applicationEvents,
    schema.applicantProfileVersions,
    schema.applicationDocumentRequirements,
    schema.applicationAccess,
    schema.applications,
    schema.schoolAdmissionSettings,
    schema.admissionCycles,
    schema.staffSchoolAccess,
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
      resultPublishAt: new Date(Date.now() + 60 * DAY),
      defaultFee: 0,
      status: "OPEN",
    })
    .returning();
  cycleId = cycle!.id;
  const [smp] = await db.select().from(schema.schools).where(eq(schema.schools.key, "smp"));
  await db.insert(schema.schoolAdmissionSettings).values({
    admissionCycleId: cycleId,
    schoolId: smp!.id,
    acceptedInstructions: ACCEPTED_TEXT,
    rejectedInstructions: "  ",
  });
});

async function interviewed() {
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
        childFullName: `Anak ${children}`,
        nik: String(6_472_010_101_000_000 + children),
        birthDate: "2014-05-01",
        sex: "FEMALE",
        schoolOfOrigin: "SD Negeri 1 Samarinda",
        guardianName: "Budi",
        guardianRelation: "FATHER",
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
  return { applicationId: application.id, userId };
}

function decideAs(
  applicationId: string,
  decision: Decision,
  options: { replaces?: Decision | null; publishNow?: boolean; as?: StaffContext } = {},
  on: Database = db,
) {
  return decide(
    on,
    options.as ?? staff,
    {
      applicationId,
      decision,
      replaces: options.replaces ?? null,
      publishNow: options.publishNow ?? false,
      idempotencyKey: crypto.randomUUID(),
    },
    {},
    OUTBOX,
  );
}

async function publishTimeIs(when: "past" | "future") {
  await db
    .update(schema.admissionCycles)
    .set({ resultPublishAt: new Date(Date.now() + (when === "past" ? -1 : 1) * 60_000) })
    .where(eq(schema.admissionCycles.id, cycleId));
}

const publish = (on: Database = db) => createResultPublisher(on, OUTBOX, log)();

async function stageOf(applicationId: string) {
  const [row] = await db
    .select({ stage: schema.applications.stage })
    .from(schema.applications)
    .where(eq(schema.applications.id, applicationId));
  return row!.stage;
}

async function written() {
  const [events] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.applicationEvents)
    .where(inArray(schema.applicationEvents.command, ["PUBLISH_ACCEPTED", "PUBLISH_NOT_ACCEPTED"]));
  const [emails] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.notifications)
    .where(inArray(schema.notifications.templateKey, ["result-accepted", "result-not-accepted"]));
  return { events: events!.n, emails: emails!.n };
}

/**
 * Lets the first `commits` transactions commit. Every later one does all its
 * writes and then fails before committing, as when the process dies there.
 */
function dyingAfter(commits: number): Database {
  let started = 0;
  return new Proxy(db, {
    get(target, key) {
      if (key === "transaction") {
        return (work: Parameters<Database["transaction"]>[0]) =>
          target.transaction(async (tx) => {
            started += 1;
            const result = await work(tx);
            if (started > commits) throw new Error("process died");
            return result;
          });
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("deciding", () => {
  it("saves a first decision as a DECIDE event the family cannot see", async () => {
    const { applicationId } = await interviewed();

    await expect(decideAs(applicationId, "ACCEPTED")).resolves.toEqual({ published: false });

    expect(await stageOf(applicationId)).toBe("DECIDED");
    const [event] = await db
      .select()
      .from(schema.applicationEvents)
      .where(
        and(
          eq(schema.applicationEvents.applicationId, applicationId),
          eq(schema.applicationEvents.command, "DECIDE"),
        ),
      );
    expect(event).toMatchObject({ familyVisible: false, actorType: "STAFF", actorId: staff.id });
    expect((await written()).emails).toBe(0);
  });

  it("keeps the family's answers identical before publication, whatever was decided", async () => {
    const { applicationId, userId } = await interviewed();
    const family = () => loadFamilyApplication(db, { userId }, applicationId);
    const [row] = await db
      .select({ registrationNumber: schema.applications.registrationNumber })
      .from(schema.applications)
      .where(eq(schema.applications.id, applicationId));
    const lookup = () =>
      checkStatus(
        db,
        {
          registrationNumber: row!.registrationNumber,
          nik: String(6_472_010_101_000_000 + children),
        },
        { userId: null, meta: { ipAddress: "203.0.113.9" } },
      );
    const before = { page: await family(), lookup: await lookup() };

    await decideAs(applicationId, "NOT_ACCEPTED");
    await decideAs(applicationId, "ACCEPTED", { replaces: "NOT_ACCEPTED" });

    const after = { page: await family(), lookup: await lookup() };
    expect(after).toEqual(before);
    expect(after.page.stage).toBe("INTERVIEWED");
    expect(after.page.schoolMessage).toBeNull();
    expect(JSON.stringify(after)).not.toMatch(/ACCEPTED|DECIDE/);
  });

  it("records a change as a new decision, and refuses one made on a stale screen", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");

    await expect(decideAs(applicationId, "NOT_ACCEPTED")).rejects.toThrow(ConflictError);
    await expect(decideAs(applicationId, "ACCEPTED", { replaces: "ACCEPTED" })).rejects.toThrow(
      ConflictError,
    );
    await decideAs(applicationId, "NOT_ACCEPTED", { replaces: "ACCEPTED" });

    const pane = await openDecision(db, staff, applicationId);
    expect(pane.decisions.map((row) => row.decision)).toEqual(["NOT_ACCEPTED", "ACCEPTED"]);
    expect(pane.decisions[0]!.by).toBe(staff.name);
    expect(pane.canDecide).toBe(true);
  });

  it("lets a principal read the board and refuses every decision", async () => {
    const { applicationId } = await interviewed();

    await expect(decideAs(applicationId, "ACCEPTED", { as: principal })).rejects.toThrow(
      ForbiddenError,
    );
    expect(await stageOf(applicationId)).toBe("INTERVIEWED");
    expect((await openDecision(db, principal, applicationId)).canDecide).toBe(false);
    const board = await listDecisionBoard(db, principal, { tab: "UNDECIDED", page: 1 });
    expect(board.rows.map((row) => row.applicationId)).toEqual([applicationId]);
  });

  it("refuses a decision once the family withdrew, without blaming a colleague", async () => {
    const { applicationId, userId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    await applyCommand(
      db,
      {
        applicationId,
        actor: { type: "FAMILY", userId },
        command: "WITHDRAW",
        payload: { payloadVersion: 1 },
        expectedSeq: 7,
        idempotencyKey: null,
      },
      OUTBOX,
    );

    await expect(decideAs(applicationId, "NOT_ACCEPTED", { replaces: "ACCEPTED" })).rejects.toThrow(
      AlreadyHandledError,
    );
    await expect(openDecision(db, staff, applicationId)).rejects.toThrow(NotFoundError);
  });

  it("counts the board per tab, and those still waiting for an interview", async () => {
    const [a, b, c] = [await interviewed(), await interviewed(), await interviewed()];
    await decideAs(a.applicationId, "ACCEPTED");
    await decideAs(b.applicationId, "NOT_ACCEPTED");
    await db
      .update(schema.applications)
      .set({ stage: "INTERVIEW_PENDING" })
      .where(eq(schema.applications.id, c.applicationId));
    await interviewed();

    const board = await listDecisionBoard(db, staff, { tab: "ACCEPTED", page: 1 });
    expect(board.counts).toEqual({
      undecided: 1,
      accepted: 1,
      notAccepted: 1,
      published: 0,
      emailed: 0,
      notInterviewed: 1,
    });
    expect(board.rows.map((row) => row.applicationId)).toEqual([a.applicationId]);
  });
});

describe("moving the announcement time", () => {
  const administrator: StaffContext = { ...staff, role: "ADMINISTRATOR" };

  /** Closed first: an open cycle would also demand everything opening needs. */
  async function schedule(resultPublishAt: Date, name = "2027/2028") {
    await db
      .update(schema.admissionCycles)
      .set({ status: "CLOSED" })
      .where(eq(schema.admissionCycles.id, cycleId));
    return saveCycleSection(db, administrator, {
      section: "schedule",
      cycleId,
      name,
      registrationOpenAt: new Date(Date.now() - 10 * DAY).toISOString(),
      registrationCloseAt: new Date(Date.now() - 5 * DAY).toISOString(),
      resultPublishAt: resultPublishAt.toISOString(),
      schools: (["smp", "smk", "sma"] as const).map((schoolKey) => ({
        schoolKey,
        isEnabled: true,
      })),
    });
  }

  async function storedPublishAt() {
    const [cycle] = await db
      .select({ at: schema.admissionCycles.resultPublishAt })
      .from(schema.admissionCycles)
      .where(eq(schema.admissionCycles.id, cycleId));
    return cycle!.at.getTime();
  }

  it("refuses a past time while decisions wait, and publishes nothing", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    const before = await storedPublishAt();

    await expect(schedule(new Date(Date.now() - 60_000))).rejects.toThrow(InThePastError);
    expect(await storedPublishAt()).toBe(before);
    expect(await publish()).toBe(0);
    expect(await stageOf(applicationId)).toBe("DECIDED");
  });

  it("still moves the time to another future moment while decisions wait", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    const later = new Date(Date.now() + 90 * DAY);

    const setup = await schedule(later);
    expect(setup.cycle.resultPublishAt).toBe(later.toISOString());
    expect(await publish()).toBe(0);
  });

  it("freezes the time once a result is out, and still saves the rest", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    await publishTimeIs("past");
    await publish();
    const published = new Date(await storedPublishAt());

    await expect(schedule(new Date(Date.now() + 90 * DAY))).rejects.toThrow(PublishedError);
    expect(await storedPublishAt()).toBe(published.getTime());

    const renamed = await schedule(published, "2027/2028 (gelombang 1)");
    expect(renamed.cycle.name).toBe("2027/2028 (gelombang 1)");
  });
});

describe("publishing", () => {
  it("publishes every decision once, and a second run writes nothing new", async () => {
    const accepted = await interviewed();
    const rejected = await interviewed();
    const undecided = await interviewed();
    await decideAs(accepted.applicationId, "ACCEPTED");
    await decideAs(rejected.applicationId, "NOT_ACCEPTED");

    expect(await publish()).toBe(0);
    await publishTimeIs("past");
    expect(await publish()).toBe(2);

    expect(await stageOf(accepted.applicationId)).toBe("REREGISTRATION");
    expect(await stageOf(rejected.applicationId)).toBe("NOT_ACCEPTED");
    expect(await stageOf(undecided.applicationId)).toBe("INTERVIEWED");
    expect(await written()).toEqual({ events: 2, emails: 2 });

    expect(await publish()).toBe(0);
    expect(await written()).toEqual({ events: 2, emails: 2 });
  });

  it("finishes a run that died halfway, and tells each family once", async () => {
    const all = [];
    for (let index = 0; index < 6; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const child = await interviewed();
      // oxlint-disable-next-line eslint/no-await-in-loop
      await decideAs(child.applicationId, index % 2 ? "ACCEPTED" : "NOT_ACCEPTED");
      all.push(child);
    }
    await publishTimeIs("past");

    expect(await publish(dyingAfter(3))).toBe(3);
    expect(await written()).toEqual({ events: 3, emails: 3 });

    expect(await publish()).toBe(3);
    expect(await publish()).toBe(0);
    expect(await written()).toEqual({ events: 6, emails: 6 });
    const stages = await Promise.all(all.map((child) => stageOf(child.applicationId)));
    expect(stages.filter((stage) => stage === "DECIDED")).toEqual([]);
  });

  it("rests an application that fails to publish instead of retrying it every tick", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    await publishTimeIs("past");
    const failures: unknown[] = [];
    const run = createResultPublisher(dyingAfter(0), OUTBOX, {
      error: (entry: unknown) => failures.push(entry),
    });

    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(failures).toHaveLength(1);
    expect(await stageOf(applicationId)).toBe("DECIDED");
    expect(await publish()).toBe(1);
  });

  it("stops between applications once the worker is stopping", async () => {
    for (let index = 0; index < 3; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      await decideAs((await interviewed()).applicationId, "ACCEPTED");
    }
    await publishTimeIs("past");
    let checks = 0;

    expect(await createResultPublisher(db, OUTBOX, log)(() => ++checks > 1)).toBe(1);
    expect(await publish()).toBe(2);
  });

  it("locks a published decision with a plain refusal", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    await publishTimeIs("past");
    await publish();

    await expect(
      decideAs(applicationId, "NOT_ACCEPTED", { replaces: "ACCEPTED", publishNow: true }),
    ).rejects.toThrow(PublishedError);
    const pane = await openDecision(db, staff, applicationId);
    expect(pane.canDecide).toBe(false);
    expect(pane.publishedAt).not.toBeNull();
  });

  it("publishes a decision made after the publish time at once, once the screen said so", async () => {
    const { applicationId } = await interviewed();
    await publishTimeIs("past");

    await expect(decideAs(applicationId, "ACCEPTED")).rejects.toThrow(PublishTimePassedError);
    expect(await stageOf(applicationId)).toBe("INTERVIEWED");

    await expect(decideAs(applicationId, "ACCEPTED", { publishNow: true })).resolves.toEqual({
      published: true,
    });
    expect(await stageOf(applicationId)).toBe("REREGISTRATION");
    expect(await written()).toEqual({ events: 1, emails: 1 });
  });

  it("keeps a late decision unsaved when publishing it fails", async () => {
    const { applicationId } = await interviewed();
    await publishTimeIs("past");

    await expect(
      decideAs(applicationId, "ACCEPTED", { publishNow: true }, failingSecondSavepoint()),
    ).rejects.toThrow("publish failed");
    expect(await stageOf(applicationId)).toBe("INTERVIEWED");
    const [decided] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.applicationEvents)
      .where(eq(schema.applicationEvents.command, "DECIDE"));
    expect(decided!.n).toBe(0);
  });

  it("shows the family the result with the school's message, or none when it is blank", async () => {
    const accepted = await interviewed();
    const rejected = await interviewed();
    await decideAs(accepted.applicationId, "ACCEPTED");
    await decideAs(rejected.applicationId, "NOT_ACCEPTED");
    await publishTimeIs("past");
    await publish();

    const good = await loadFamilyApplication(db, accepted, accepted.applicationId);
    expect(good).toMatchObject({ stage: "REREGISTRATION", schoolMessage: ACCEPTED_TEXT });
    expect(good.events.at(-1)?.command).toBe("PUBLISH_ACCEPTED");
    const bad = await loadFamilyApplication(db, rejected, rejected.applicationId);
    expect(bad).toMatchObject({ stage: "NOT_ACCEPTED", schoolMessage: null });
  });

  it("sends the result email from the worker's tick, with the school's message", async () => {
    const { applicationId } = await interviewed();
    await decideAs(applicationId, "ACCEPTED");
    await publishTimeIs("past");
    const mailer = createFakeMailer();
    const worker = createNotificationWorker({
      db,
      databaseUrl,
      mailer,
      log,
      codeMinutes: 5,
      publishResults: createResultPublisher(db, OUTBOX, log),
    });
    try {
      await worker.poll();
    } finally {
      await worker.stop();
    }

    const results = mailer.sent.filter((mail) => mail.subject.startsWith("Selamat"));
    expect(results.map((mail) => mail.to)).toEqual([`family-${children}@example.test`]);
    expect(results[0]!.text).toContain(ACCEPTED_TEXT);
    const board = await listDecisionBoard(db, staff, { tab: "ACCEPTED", page: 1 });
    expect(board.counts).toMatchObject({ published: 1, emailed: 1 });
    expect(board.rows[0]).toMatchObject({ applicationId, published: true });
  });
});

/** The decision's savepoint commits; the publish savepoint after it throws. */
function failingSecondSavepoint(): Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === "transaction") {
        return (work: Parameters<Database["transaction"]>[0]) =>
          target.transaction((tx) => {
            let savepoints = 0;
            const wrapped = new Proxy(tx, {
              get(inner, name) {
                if (name === "transaction") {
                  return (nested: Parameters<typeof tx.transaction>[0]) => {
                    savepoints += 1;
                    if (savepoints === 2) throw new Error("publish failed");
                    return inner.transaction(nested);
                  };
                }
                const value: unknown = Reflect.get(inner, name);
                return typeof value === "function" ? value.bind(inner) : value;
              },
            });
            return work(wrapped);
          });
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
