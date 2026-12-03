import type { ScheduleResult } from "@mbs/api-contract";
import { createDatabase, schema, type Database } from "@mbs/db";
import { and, eq, sql } from "drizzle-orm";
import Fastify from "fastify";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AlreadyHandledError,
  ForbiddenError,
  InThePastError,
  MissingWhereError,
  NotFoundError,
  NotStartedError,
} from "../../errors.ts";
import { resetTables } from "../../test/reset.ts";
import {
  addNote,
  applyCommand,
  loadFamilyApplication,
  submitApplication,
} from "../application/service.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { createFakeMailer } from "../notification/email.ts";
import { createNotificationWorker } from "../notification/worker.ts";
import * as interview from "./service.ts";

const OUTBOX = { familyAppUrl: "http://localhost:5173" };
const DAY = 86_400_000;
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://mbs:mbs_local_dev@localhost:5432/mbs_core";
const db: Database = createDatabase(databaseUrl);

afterAll(() => db.$client.end());

const staff: StaffContext = {
  id: "00000000-0000-0000-0000-0000000000aa",
  name: "Fitri Handayani",
  role: "STAFF",
  schoolKeys: ["smp", "smk", "sma"],
  authUserId: "auth-staff",
};
const interviewer = { id: "00000000-0000-0000-0000-0000000000bb", name: "Hanafi Lubis" };
const principal: StaffContext = { ...staff, role: "PRINCIPAL" };
const outsider = { id: "00000000-0000-0000-0000-0000000000cc", name: "Guru SMA" };

function day(days = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Makassar" }).format(
    new Date(Date.now() + days * DAY),
  );
}

/** Fakes the API's clock only. Postgres `now()` stays real, so desk-tab tests must stay on today. */
function clockAt(date: string, time: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${date}T${time}:00+08:00`));
}

afterEach(() => {
  vi.useRealTimers();
});

let cycleId: string;

beforeEach(async () => {
  await resetTables(db, [
    schema.auditLogs,
    schema.interviewOutcomes,
    schema.interviews,
    schema.notificationAttempts,
    schema.notifications,
    schema.applicationEvents,
    schema.applicantProfileVersions,
    schema.applicationDocumentRequirements,
    schema.applicationAccess,
    schema.applications,
    schema.admissionCycles,
    schema.staffSchoolAccess,
    schema.staffUsers,
    schema.user,
  ]);
  await db
    .insert(schema.schools)
    .values([{ key: "smp" }, { key: "smk" }, { key: "sma" }])
    .onConflictDoNothing();
  await db.insert(schema.user).values({
    id: "family-1",
    name: "family-1",
    email: "family-1@example.test",
    emailVerified: true,
    updatedAt: new Date(),
  });
  await db.insert(schema.staffUsers).values([
    { id: staff.id, name: staff.name, role: "STAFF" },
    { id: interviewer.id, name: interviewer.name, role: "STAFF" },
    { id: outsider.id, name: outsider.name, role: "STAFF" },
  ]);
  const schools = new Map(
    (await db.select().from(schema.schools)).map((school) => [school.key, school.id]),
  );
  await db
    .insert(schema.staffSchoolAccess)
    .values([
      ...[staff.id, interviewer.id].map((staffId) => ({ staffId, schoolId: schools.get("smp")! })),
      { staffId: outsider.id, schoolId: schools.get("sma")! },
    ]);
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
});

let children = 0;

async function readyForInterview(
  mode: "OFFLINE" | "ONLINE" = "OFFLINE",
  userId = "family-1",
  schoolKey: "smp" | "smk" | "sma" = "smp",
) {
  children += 1;
  const { application } = await submitApplication(
    db,
    {
      cycleId,
      schoolKey,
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
  const steps = [
    [family, "CHANGE_INTERVIEW_MODE", { payloadVersion: 1, mode }],
    [family, "SUBMIT_DOCUMENTS", { payloadVersion: 1 }],
    [{ type: "STAFF", staff }, "VERIFY_DOCUMENTS", { payloadVersion: 1 }],
    [{ type: "STAFF", staff }, "ADVANCE_TO_INTERVIEW", { payloadVersion: 1 }],
  ] as const;
  for (const [index, [actor, command, payload]] of steps.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop
    await applyCommand(
      db,
      {
        applicationId: application.id,
        actor,
        command,
        payload,
        expectedSeq: index + 1,
        idempotencyKey: null,
      },
      OUTBOX,
    );
  }
  return application.id;
}

function schedule(
  applicationIds: string[],
  options: Partial<Parameters<typeof interview.scheduleInterviews>[2]> = {},
) {
  return interview.scheduleInterviews(
    db,
    staff,
    {
      applicationIds,
      date: day(1),
      time: "08:00",
      gapMinutes: 30,
      interviewerStaffId: interviewer.id,
      place: "Ruang tamu, Gedung A",
      seenClashes: [],
      ...options,
    },
    {},
    OUTBOX,
  );
}

function seen(result: ScheduleResult) {
  if (result.saved) throw new Error("Expected clashes.");
  return result.clashes;
}

async function stageOf(applicationId: string) {
  const [row] = await db
    .select({ stage: schema.applications.stage })
    .from(schema.applications)
    .where(eq(schema.applications.id, applicationId));
  return row!.stage;
}

async function interviewsOf(applicationId: string) {
  return db
    .select()
    .from(schema.interviews)
    .where(eq(schema.interviews.applicationId, applicationId))
    .orderBy(schema.interviews.sequence);
}

async function emailsOf(applicationId: string, templateKey: string) {
  return db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.applicationId, applicationId),
        eq(schema.notifications.templateKey, templateKey),
      ),
    );
}

describe("scheduling", () => {
  it("gives one child a time, moves the stage and emails the family the time and place", async () => {
    const id = await readyForInterview();

    expect(await schedule([id], { message: "Bawa kartu keluarga asli." })).toEqual({
      saved: true,
      scheduled: 1,
      skipped: [],
    });

    expect(await stageOf(id)).toBe("INTERVIEW_SCHEDULED");
    const [row] = await interviewsOf(id);
    expect(row).toMatchObject({
      sequence: 1,
      mode: "OFFLINE",
      place: "Ruang tamu, Gedung A",
      link: null,
      startsAt: new Date(`${day(1)}T08:00:00+08:00`),
    });
    const [email] = await emailsOf(id, "interview-scheduled");
    expect(email?.bodyText).toContain("Jam: 08.00 WITA");
    expect(email?.bodyText).toContain("Tempat: Ruang tamu, Gedung A");
    expect(email?.bodyText).toContain("Bawa kartu keluarga asli.");
  });

  it("refuses an online interview without a link, in the service and in the table", async () => {
    const id = await readyForInterview("ONLINE");

    await expect(schedule([id])).rejects.toMatchObject({
      constructor: MissingWhereError,
      data: { field: "link" },
    });
    expect(await stageOf(id)).toBe("INTERVIEW_PENDING");

    await expect(
      db.insert(schema.interviews).values({
        applicationId: id,
        sequence: 1,
        mode: "ONLINE",
        startsAt: new Date(),
        interviewerStaffId: interviewer.id,
        place: "Ruang tamu",
        createdByStaffId: staff.id,
      }),
    ).rejects.toMatchObject({ cause: { constraint_name: "interviews_place_or_link" } });

    await schedule([id], { link: "https://meet.example.id/abc" });
    const [row] = await interviewsOf(id);
    expect(row).toMatchObject({ mode: "ONLINE", link: "https://meet.example.id/abc", place: null });
  });

  it("schedules many at once, each at the time the screen showed, leaving a skipped child's slot empty", async () => {
    const ids = [await readyForInterview(), await readyForInterview("ONLINE")];
    const taken = await readyForInterview();
    await schedule([taken], { date: day(2) });

    const result = await schedule([ids[0]!, taken, ids[1]!], {
      link: "https://meet.example.id/abc",
    });

    expect(result).toEqual({ saved: true, scheduled: 2, skipped: [taken] });
    const [first] = await interviewsOf(ids[0]!);
    const [second] = await interviewsOf(ids[1]!);
    expect(first).toMatchObject({
      mode: "OFFLINE",
      startsAt: new Date(`${day(1)}T08:00:00+08:00`),
    });
    expect(second).toMatchObject({
      mode: "ONLINE",
      startsAt: new Date(`${day(1)}T09:00:00+08:00`),
    });
    expect(await interviewsOf(taken)).toHaveLength(1);
    for (const id of ids) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      expect(await emailsOf(id, "interview-scheduled")).toHaveLength(1);
    }
  });

  it("warns of a clash instead of refusing, and saves once the clash is confirmed", async () => {
    const [first, second] = [await readyForInterview(), await readyForInterview()];
    await schedule([first]);

    const warned = await schedule([second], { time: "08:15" });
    expect(warned).toMatchObject({
      saved: false,
      clashes: [{ with: { applicationId: first, childName: expect.any(String) } }],
    });
    expect(await stageOf(second)).toBe("INTERVIEW_PENDING");

    expect(await schedule([second], { time: "08:15", seenClashes: seen(warned) })).toMatchObject({
      saved: true,
      scheduled: 1,
    });
    expect(await schedule([await readyForInterview()], { time: "08:45" })).toMatchObject({
      saved: true,
    });
  });

  it("refuses clashes the screen did not show, and answers with all it finds now", async () => {
    const booked = await readyForInterview();
    await schedule([booked]);
    const ids = [await readyForInterview(), await readyForInterview()];

    const warned = await schedule(ids, { time: "07:45" });
    expect(warned).toMatchObject({ saved: false, clashes: [{}, {}] });
    const stale = seen(warned).slice(0, 1);

    expect(await schedule(ids, { time: "07:45", seenClashes: stale })).toEqual(warned);
    expect(await stageOf(ids[0]!)).toBe("INTERVIEW_PENDING");

    expect(await schedule(ids, { time: "07:45", seenClashes: seen(warned) })).toMatchObject({
      saved: true,
      scheduled: 2,
    });
  });

  it("warns of a clash inside one batch when the gap is shorter than an interview", async () => {
    const ids = [await readyForInterview(), await readyForInterview()];

    expect(await schedule(ids, { gapMinutes: 15 })).toMatchObject({
      saved: false,
      clashes: [{ with: { applicationId: ids[0] } }],
    });
  });

  it("schedules 100 children in one call within five seconds", async () => {
    // One account registers at most ten children.
    const families = Array.from({ length: 10 }, (_, index) => `family-bulk-${index}`);
    await db.insert(schema.user).values(
      families.map((id) => ({
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
        updatedAt: new Date(),
      })),
    );
    const ids: string[] = [];
    for (let index = 0; index < 100; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      ids.push(await readyForInterview("OFFLINE", families[index % 10]));
    }

    const started = performance.now();
    const result = await schedule(ids, { gapMinutes: 30, seenClashes: [] });
    const took = performance.now() - started;

    expect(result).toEqual({ saved: true, scheduled: 100, skipped: [] });
    expect(took).toBeLessThan(5000);
    const [emails] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.notifications)
      .where(eq(schema.notifications.templateKey, "interview-scheduled"));
    expect(emails?.n).toBe(100);
  }, 120_000);

  it("books a child once when two staff schedule it at the same moment", async () => {
    const id = await readyForInterview();

    const results = await Promise.all([schedule([id]), schedule([id], { time: "10:00" })]);

    expect(results).toEqual(
      expect.arrayContaining([
        { saved: true, scheduled: 1, skipped: [] },
        { saved: true, scheduled: 0, skipped: [id] },
      ]),
    );
    expect(await interviewsOf(id)).toHaveLength(1);
    expect(await emailsOf(id, "interview-scheduled")).toHaveLength(1);
  });

  it("refuses an interviewer who shares no school with the caller", async () => {
    const id = await readyForInterview();
    await expect(
      interview.scheduleInterviews(
        db,
        { ...staff, schoolKeys: ["smp"] },
        {
          applicationIds: [id],
          date: day(1),
          time: "08:00",
          gapMinutes: 30,
          interviewerStaffId: outsider.id,
          place: "Ruang tamu",
          seenClashes: [],
        },
        {},
        OUTBOX,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses a principal", async () => {
    const id = await readyForInterview();
    await expect(
      interview.scheduleInterviews(
        db,
        principal,
        {
          applicationIds: [id],
          date: day(1),
          time: "08:00",
          gapMinutes: 30,
          interviewerStaffId: interviewer.id,
          place: "Ruang tamu",
          seenClashes: [],
        },
        {},
        OUTBOX,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses an interviewer who does not cover every child's school", async () => {
    const smp = await readyForInterview();
    const sma = await readyForInterview("OFFLINE", "family-1", "sma");

    await expect(schedule([smp], { interviewerStaffId: outsider.id })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(schedule([smp, sma])).rejects.toBeInstanceOf(NotFoundError);
    expect(await stageOf(smp)).toBe("INTERVIEW_PENDING");

    const offered = await interview.listInterviewersFor(db, staff);
    expect(offered).toEqual(
      expect.arrayContaining([
        { ...interviewer, schoolKeys: ["smp"] },
        { ...outsider, schoolKeys: ["sma"] },
      ]),
    );

    const [smpSchool] = await db
      .select({ id: schema.schools.id })
      .from(schema.schools)
      .where(eq(schema.schools.key, "smp"));
    await db
      .insert(schema.staffSchoolAccess)
      .values({ staffId: outsider.id, schoolId: smpSchool!.id });
    expect(await schedule([smp, sma], { interviewerStaffId: outsider.id })).toMatchObject({
      saved: true,
      scheduled: 2,
    });
  });

  it("refuses a time that has already passed, today or earlier", async () => {
    const id = await readyForInterview();

    await expect(schedule([id], { date: day(-1) })).rejects.toBeInstanceOf(InThePastError);
    clockAt(day(0), "10:00");
    await expect(schedule([id], { date: day(0), time: "09:59" })).rejects.toBeInstanceOf(
      InThePastError,
    );
    expect(await stageOf(id)).toBe("INTERVIEW_PENDING");
    expect(await schedule([id], { date: day(0), time: "10:00" })).toMatchObject({ saved: true });
  });
});

describe("busy times", () => {
  it("answer only for an interviewer the caller could pick", async () => {
    await expect(
      interview.listBusyTimes(
        db,
        { ...staff, schoolKeys: ["smp"] },
        {
          interviewerStaffId: outsider.id,
          date: day(1),
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(
      await interview.listBusyTimes(db, staff, { interviewerStaffId: outsider.id, date: day(1) }),
    ).toEqual([]);
  });
});

describe("rescheduling", () => {
  it("adds a row and keeps the old one as it was", async () => {
    const id = await readyForInterview();
    await schedule([id]);
    const [old] = await interviewsOf(id);

    await interview.rescheduleInterview(
      db,
      staff,
      {
        interviewId: old!.id,
        date: day(2),
        time: "10:00",
        interviewerStaffId: staff.id,
        place: "Aula",
        message: "Jadwalnya kami geser.",
        seenClashes: [],
      },
      {},
      OUTBOX,
    );

    const rows = await interviewsOf(id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(old);
    expect(rows[1]).toMatchObject({ sequence: 2, place: "Aula", interviewerStaffId: staff.id });
    expect(await stageOf(id)).toBe("INTERVIEW_SCHEDULED");

    const opened = await interview.openInterviews(db, staff, id);
    expect(opened.interviews.map((row) => row.replaced)).toEqual([false, true]);
    const [email] = await emailsOf(id, "interview-rescheduled");
    expect(email?.bodyText).toContain("berubah");
    expect(email?.bodyText).toContain("Jam: 10.00 WITA");

    await expect(
      interview.rescheduleInterview(
        db,
        staff,
        {
          interviewId: old!.id,
          date: day(3),
          time: "10:00",
          interviewerStaffId: staff.id,
          place: "Aula",
          seenClashes: [],
        },
        {},
        OUTBOX,
      ),
    ).rejects.toBeInstanceOf(AlreadyHandledError);
  });
  it("lets only one of two reschedules of the same time through", async () => {
    const id = await readyForInterview();
    await schedule([id]);
    const [old] = await interviewsOf(id);
    const move = (time: string) =>
      interview.rescheduleInterview(
        db,
        staff,
        {
          interviewId: old!.id,
          date: day(2),
          time,
          interviewerStaffId: interviewer.id,
          place: "Aula",
          seenClashes: [],
        },
        {},
        OUTBOX,
      );

    const results = await Promise.allSettled([move("09:00"), move("11:00")]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: expect.any(AlreadyHandledError),
    });
    expect(await interviewsOf(id)).toHaveLength(2);
  });

  it("refuses a past time and an interviewer outside the child's school", async () => {
    const id = await readyForInterview();
    await schedule([id]);
    const [old] = await interviewsOf(id);
    const move = (changes: { date?: string; interviewerStaffId?: string }) =>
      interview.rescheduleInterview(
        db,
        staff,
        {
          interviewId: old!.id,
          date: day(2),
          time: "10:00",
          interviewerStaffId: interviewer.id,
          place: "Aula",
          seenClashes: [],
          ...changes,
        },
        {},
        OUTBOX,
      );

    await expect(move({ date: day(-1) })).rejects.toBeInstanceOf(InThePastError);
    await expect(move({ interviewerStaffId: outsider.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await interviewsOf(id)).toHaveLength(1);
  });
});

describe("recording the interview", () => {
  async function scheduled(mode: "OFFLINE" | "ONLINE" = "OFFLINE") {
    const id = await readyForInterview(mode);
    const date = day(1);
    await schedule([id], { date, link: "https://meet.example.id/abc" });
    const [row] = await interviewsOf(id);
    clockAt(date, "08:05");
    return { id, interviewId: row!.id };
  }

  const record = (interviewId: string, outcome: "ATTENDED" | "NO_SHOW", message?: string) =>
    interview.recordOutcome(
      db,
      staff,
      {
        interviewId,
        outcome,
        ...(message === undefined ? {} : { message }),
        idempotencyKey: crypto.randomUUID(),
      },
      {},
      OUTBOX,
    );

  it("moves an attended child on, once, and the family reads only the message", async () => {
    const { id, interviewId } = await scheduled();

    await record(interviewId, "ATTENDED", "Terima kasih sudah datang tepat waktu.");

    expect(await stageOf(id)).toBe("INTERVIEWED");
    await expect(record(interviewId, "ATTENDED")).rejects.toBeInstanceOf(AlreadyHandledError);
    const family = await loadFamilyApplication(db, { userId: "family-1" }, id);
    expect(family.events.at(-1)).toMatchObject({
      command: "RECORD_ATTENDED",
      reason: "Terima kasih sudah datang tepat waktu.",
    });
    expect(family.interview).toBeNull();
  });

  it("refuses an outcome before the interview starts", async () => {
    const id = await readyForInterview();
    const date = day(1);
    await schedule([id], { date });
    const [row] = await interviewsOf(id);

    clockAt(date, "07:59");
    await expect(record(row!.id, "ATTENDED")).rejects.toBeInstanceOf(NotStartedError);
    expect(await stageOf(id)).toBe("INTERVIEW_SCHEDULED");

    clockAt(date, "08:00");
    await record(row!.id, "ATTENDED");
    expect(await stageOf(id)).toBe("INTERVIEWED");
  });

  it("sends a missed interview back to scheduling, marked as missed", async () => {
    const { id, interviewId } = await scheduled();

    await record(interviewId, "NO_SHOW");

    expect(await stageOf(id)).toBe("INTERVIEW_PENDING");
    const waiting = await interview.listInterviewDesk(db, staff, { tab: "WAITING", page: 1 });
    expect(waiting.rows).toMatchObject([{ applicationId: id, missedBefore: true }]);
    const done = await interview.listInterviewDesk(db, staff, { tab: "DONE", page: 1 });
    expect(done.rows).toMatchObject([{ interview: { id: interviewId, outcome: "NO_SHOW" } }]);

    await schedule([id], { date: day(1) });
    expect((await interviewsOf(id)).map((row) => row.sequence)).toEqual([1, 2]);
  });

  it("lists today's times in order and leaves tomorrow's for later", async () => {
    const today = await readyForInterview();
    const tomorrow = await readyForInterview();
    clockAt(day(0), "00:00");
    await schedule([today], { date: day(0), time: "09:00" });
    await schedule([tomorrow], { date: day(1), time: "08:00" });

    const desk = await interview.listInterviewDesk(db, staff, { tab: "TODAY", page: 1 });

    expect(desk.rows.map((row) => row.applicationId)).toEqual([today]);
    expect(desk.counts).toEqual({ waiting: 0, today: 1, upcoming: 1, done: 0 });
  });
});

describe("notes", () => {
  it("cannot be edited, and a new one can still be added", async () => {
    const id = await readyForInterview();
    await addNote(
      db,
      {
        applicationId: id,
        actor: { type: "STAFF", staff },
        note: "Perlu ditanya soal asrama.",
        idempotencyKey: crypto.randomUUID(),
      },
      OUTBOX,
    );

    await expect(
      db.execute(
        sql`update application_events set payload = '{"payloadVersion":1,"note":"diubah"}' where command = 'ADD_NOTE'`,
      ),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/append-only/) } });

    await addNote(
      db,
      {
        applicationId: id,
        actor: { type: "STAFF", staff },
        note: "Catatan kedua.",
        idempotencyKey: crypto.randomUUID(),
      },
      OUTBOX,
    );
    const opened = await interview.openInterviews(db, staff, id);
    expect(opened.notes.map((note) => note.text)).toEqual([
      "Perlu ditanya soal asrama.",
      "Catatan kedua.",
    ]);
  });

  it("never reach the family, who see the time, place and message", async () => {
    const id = await readyForInterview();
    await addNote(
      db,
      {
        applicationId: id,
        actor: { type: "STAFF", staff },
        note: "RAHASIA PANITIA",
        idempotencyKey: crypto.randomUUID(),
      },
      OUTBOX,
    );
    await schedule([id], { message: "Datang 15 menit lebih awal." });

    const family = await loadFamilyApplication(db, { userId: "family-1" }, id);

    expect(JSON.stringify(family)).not.toContain("RAHASIA");
    expect(family.interview).toMatchObject({
      startsAt: new Date(`${day(1)}T08:00:00+08:00`).toISOString(),
      mode: "OFFLINE",
      place: "Ruang tamu, Gedung A",
      link: null,
      message: "Datang 15 menit lebih awal.",
    });
    expect(family.interview?.calendar).toContain(`UID:${id}@ppdb.mbss.sch.id`);
  });

  it("the interview rows refuse edits too", async () => {
    const id = await readyForInterview();
    await schedule([id]);

    await expect(
      db.execute(sql`update interviews set place = 'Aula' where application_id = ${id}`),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/append-only/) } });
  });
});

describe("the email", () => {
  it("carries a calendar file whose entry moves when the time changes", async () => {
    const id = await readyForInterview();
    await schedule([id]);
    const [first] = await interviewsOf(id);
    await interview.rescheduleInterview(
      db,
      staff,
      {
        interviewId: first!.id,
        date: day(2),
        time: "10:00",
        interviewerStaffId: interviewer.id,
        place: "Aula",
        seenClashes: [],
      },
      {},
      OUTBOX,
    );

    const mailer = createFakeMailer();
    const worker = createNotificationWorker({
      db,
      databaseUrl,
      mailer,
      log: Fastify({ logger: false }).log,
      codeMinutes: 5,
    });
    try {
      await worker.poll();
    } finally {
      await worker.stop();
    }

    const calendar = (subject: string) =>
      mailer.sent.find((mail) => mail.subject.startsWith(subject))?.attachments?.[0];
    const scheduledFile = calendar("Jadwal wawancara sudah dibuat");
    const movedFile = calendar("Jadwal wawancara berubah");
    expect(scheduledFile).toMatchObject({ filename: "wawancara.ics" });
    expect(scheduledFile?.content).toContain("SEQUENCE:0");
    expect(movedFile?.content).toContain("SEQUENCE:1");
    expect(movedFile?.content).toContain(`UID:${id}@ppdb.mbss.sch.id`);
    expect(scheduledFile?.content).toContain(`UID:${id}@ppdb.mbss.sch.id`);
    expect(mailer.sent.find((mail) => mail.subject.startsWith("Pendaftaran"))?.attachments).toBe(
      undefined,
    );
  });
});
