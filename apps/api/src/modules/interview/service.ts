import { randomUUID } from "node:crypto";

import {
  COMMAND_PAYLOADS,
  INTERVIEW_PAGE_SIZE,
  type ApplicationInterviews,
  type BusyInput,
  type BusySlot,
  type Clash,
  type InterviewDeskPage,
  type InterviewMode,
  type ListInterviewsInput,
  type RecordOutcomeInput,
  type RescheduleInterviewInput,
  type ScheduleInterviewsInput,
  type ScheduleResult,
  type SeenClash,
} from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { INTERVIEW_MINUTES, isSchoolKey, type SchoolKey } from "@mbs/school-config";
import { inArray, sql } from "drizzle-orm";

import {
  AlreadyHandledError,
  ForbiddenError,
  IllegalTransitionError,
  InThePastError,
  isUniqueViolation,
  MissingWhereError,
  NotFoundError,
  NotStartedError,
} from "../../errors.ts";
import { runCommand, type RequestMeta } from "../application/service.ts";
import { transition } from "../application/stages.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { enqueueEventEmails, type OutboxSettings } from "../notification/outbox.ts";
import {
  findApplicationForDesk,
  findInterviewForStaff,
  findLiveInterviewId,
  insertInterviews,
  insertOutcome,
  listBusy,
  listDesk,
  listInterviewers,
  listInterviewsOf,
  listNotesOf,
  lockForScheduling,
} from "./repository.ts";

const MINUTE = 60_000;

/** Samarinda keeps UTC+8 all year, so a fixed offset is exact. */
function instant(date: string, time: string) {
  return new Date(`${date}T${time}:00+08:00`);
}

export async function listInterviewDesk(
  db: Database,
  staff: StaffContext,
  input: ListInterviewsInput,
): Promise<InterviewDeskPage> {
  const { rows, counts, total } = await listDesk(db, staff.schoolKeys, input.tab, input.page);
  return {
    rows: rows.map((row) => ({
      ...row,
      schoolKey: schoolKeyOf(row),
      waitingSince: row.waitingSince.toISOString(),
      interview: row.interview && {
        ...row.interview,
        startsAt: row.interview.startsAt.toISOString(),
      },
    })),
    counts,
    total,
    page: input.page,
    pageSize: INTERVIEW_PAGE_SIZE,
  };
}

export async function openInterviews(
  db: Database,
  staff: StaffContext,
  applicationId: string,
): Promise<ApplicationInterviews> {
  const found = await findApplicationForDesk(db, applicationId, staff.schoolKeys);
  if (!found) throw new NotFoundError("No such application.");
  const [interviews, notes] = await Promise.all([
    listInterviewsOf(db, applicationId),
    listNotesOf(db, applicationId),
  ]);
  return {
    ...found,
    schoolKey: schoolKeyOf(found),
    interviews: interviews.map((row, index) => ({
      ...row,
      startsAt: row.startsAt.toISOString(),
      scheduledAt: row.scheduledAt.toISOString(),
      replaced: index > 0 && row.outcome === null,
    })),
    notes: notes.map(({ payload, author, at }) => ({
      text: "note" in payload ? payload.note : "",
      author,
      at: at.toISOString(),
    })),
    canAct:
      staff.role !== "PRINCIPAL" &&
      (found.stage === "INTERVIEW_PENDING" || found.stage === "INTERVIEW_SCHEDULED"),
  };
}

export async function listInterviewersFor(db: Database, staff: StaffContext) {
  const rows = await listInterviewers(db, staff.schoolKeys);
  return rows.map((row) => ({
    ...row,
    schoolKeys: row.schoolKeys.map((schoolKey) => schoolKeyOf({ schoolKey })),
  }));
}

export async function listBusyTimes(
  db: Database,
  staff: StaffContext,
  input: BusyInput,
): Promise<BusySlot[]> {
  await refuseUnknownInterviewer(db, staff, input.interviewerStaffId, []);
  const rows = await listBusy(db, {
    interviewerStaffId: input.interviewerStaffId,
    from: instant(input.date, "00:00"),
    to: instant(input.date, "23:59"),
    schoolKeys: staff.schoolKeys,
    except: [],
  });
  return rows.map((row) => ({ ...row, startsAt: row.startsAt.toISOString() }));
}

type Slot = { applicationId: string; at: Date; childName: string };

/**
 * Two interviews clash when one interviewer would hold both inside one
 * interview's length. Checked against what is already booked and inside the
 * request itself.
 */
async function findClashes(
  db: Database | Transaction,
  staff: StaffContext,
  interviewerStaffId: string,
  slots: readonly Slot[],
): Promise<Clash[]> {
  const times = slots.map((slot) => slot.at.getTime());
  const busy = await listBusy(db, {
    interviewerStaffId,
    from: new Date(Math.min(...times)),
    to: new Date(Math.max(...times)),
    schoolKeys: staff.schoolKeys,
    except: slots.map((slot) => slot.applicationId),
  });
  const near = (a: Date, b: Date) =>
    Math.abs(a.getTime() - b.getTime()) < INTERVIEW_MINUTES * MINUTE;

  const clashes: Clash[] = [];
  for (const [index, slot] of slots.entries()) {
    for (const other of busy) {
      if (near(slot.at, other.startsAt)) {
        clashes.push({
          at: slot.at.toISOString(),
          with: { ...other, startsAt: other.startsAt.toISOString() },
        });
      }
    }
    for (const earlier of slots.slice(0, index)) {
      if (near(slot.at, earlier.at)) {
        clashes.push({
          at: slot.at.toISOString(),
          with: {
            applicationId: earlier.applicationId,
            startsAt: earlier.at.toISOString(),
            childName: earlier.childName,
          },
        });
      }
    }
  }
  return clashes;
}

const clashKey = (clash: SeenClash) => `${Date.parse(clash.at)}/${Date.parse(clash.with.startsAt)}`;

function hasUnseenClash(clashes: readonly Clash[], seen: readonly SeenClash[]) {
  const shown = new Set(seen.map(clashKey));
  return clashes.some((clash) => !shown.has(clashKey(clash)));
}

type Where = Pick<ScheduleInterviewsInput, "place" | "link">;

function whereFor(mode: InterviewMode, input: Where) {
  if (mode === "ONLINE") {
    if (!input.link) throw new MissingWhereError("link");
    return { place: null, link: input.link };
  }
  if (!input.place) throw new MissingWhereError("place");
  return { place: input.place, link: null };
}

/** Only someone the screen could have offered. */
async function refuseUnknownInterviewer(
  db: Database | Transaction,
  staff: StaffContext,
  staffId: string,
  childSchools: readonly string[],
) {
  const offered = await listInterviewers(db, staff.schoolKeys);
  const found = offered.find((each) => each.id === staffId);
  if (!found || !childSchools.every((key) => found.schoolKeys.includes(key))) {
    throw new NotFoundError("No such interviewer.");
  }
}

function refuseThePast(at: Date) {
  if (at.getTime() < Date.now()) throw new InThePastError("That time has already passed.");
}

/**
 * One or many at once, in one transaction. An application someone else has
 * already scheduled is skipped, not refused, so a batch never fails because of
 * one child, and pressing the button twice schedules each child once.
 */
export async function scheduleInterviews(
  db: Database,
  staff: StaffContext,
  input: ScheduleInterviewsInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
): Promise<ScheduleResult> {
  if (staff.role === "PRINCIPAL") throw new ForbiddenError("Not allowed.");
  const ids = [...new Set(input.applicationIds)];
  const start = instant(input.date, input.time);
  refuseThePast(start);

  return db.transaction(async (tx) => {
    const locked = new Map(
      (await lockForScheduling(tx, ids, staff.schoolKeys)).map((row) => [row.id, row]),
    );
    const ready = ids.flatMap((id, position) => {
      const application = locked.get(id);
      if (!application) return [];
      const result = transition(application.stage, "SCHEDULE_INTERVIEW", "STAFF");
      return result.ok ? [{ application, result, position }] : [];
    });
    await refuseUnknownInterviewer(
      tx,
      staff,
      input.interviewerStaffId,
      ready.map(({ application }) => application.schoolKey),
    );
    const scheduling = new Set(ready.map(({ application }) => application.id));
    const skipped = ids.filter((id) => !scheduling.has(id));
    if (ready.length === 0) return { saved: true, scheduled: 0, skipped };

    const planned = ready.map(({ application, result, position }) => {
      const mode = application.interviewMode ?? "OFFLINE";
      return {
        application,
        result,
        id: randomUUID(),
        mode,
        at: new Date(start.getTime() + position * input.gapMinutes * MINUTE),
        ...whereFor(mode, input),
      };
    });

    const clashes = await findClashes(
      tx,
      staff,
      input.interviewerStaffId,
      planned.map(({ application, at }) => ({
        applicationId: application.id,
        at,
        childName: application.childName,
      })),
    );
    if (hasUnseenClash(clashes, input.seenClashes)) return { saved: false, clashes };

    await insertInterviews(
      tx,
      planned.map(({ application, id, mode, at, place, link }) => ({
        id,
        applicationId: application.id,
        sequence: application.nextSequence,
        mode,
        startsAt: at,
        interviewerStaffId: input.interviewerStaffId,
        place,
        link,
        message: input.message ?? null,
        createdByStaffId: staff.id,
      })),
    );

    const events = await tx
      .insert(schema.applicationEvents)
      .values(
        planned.map(({ application, result, id }) => {
          const payload = COMMAND_PAYLOADS.SCHEDULE_INTERVIEW.parse({
            payloadVersion: 1,
            interviewId: id,
          });
          return {
            applicationId: application.id,
            seq: application.lastEventSeq + 1,
            command: "SCHEDULE_INTERVIEW" as const,
            fromStage: application.stage,
            toStage: result.to,
            actorType: "STAFF" as const,
            actorId: staff.id,
            familyVisible: result.familyVisible,
            payload,
            payloadVersion: payload.payloadVersion,
            ...meta,
            createdAt: sql`clock_timestamp()`,
          };
        }),
      )
      .returning({
        id: schema.applicationEvents.id,
        applicationId: schema.applicationEvents.applicationId,
      });

    const { applications, applicationEvents } = schema;
    await tx.execute(sql`
      update ${applications}
      set stage = 'INTERVIEW_SCHEDULED',
          last_event_seq = ${applications.lastEventSeq} + 1,
          stage_changed_at = written.created_at,
          updated_at = written.created_at
      from (
        select ${applicationEvents.applicationId} as application_id,
               ${applicationEvents.createdAt} as created_at
        from ${applicationEvents}
        where ${inArray(
          applicationEvents.id,
          events.map((event) => event.id),
        )}
      ) written
      where ${applications.id} = written.application_id
    `);

    const eventOf = new Map(events.map((event) => [event.applicationId, event.id]));
    for (const { application, id } of planned) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      await enqueueEventEmails(tx, {
        applicationId: application.id,
        eventId: eventOf.get(application.id)!,
        schoolKey: schoolKeyOf(application),
        registrationNumber: application.registrationNumber,
        staffReason: null,
        interviewId: id,
        template: "interview-scheduled",
        settings: outbox,
      });
    }

    return { saved: true, scheduled: planned.length, skipped };
  });
}

export async function rescheduleInterview(
  db: Database,
  staff: StaffContext,
  input: RescheduleInterviewInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
): Promise<ScheduleResult> {
  const found = await findInterviewForStaff(db, input.interviewId, staff.schoolKeys);
  if (!found) throw new NotFoundError("No such interview.");
  if (staff.role === "PRINCIPAL") throw new ForbiddenError("Not allowed.");
  await refuseUnknownInterviewer(db, staff, input.interviewerStaffId, [found.schoolKey]);

  const { interview } = found;
  const where = whereFor(interview.mode, input);
  const at = instant(input.date, input.time);
  refuseThePast(at);
  const clashes = await findClashes(db, staff, input.interviewerStaffId, [
    { applicationId: interview.applicationId, at, childName: "" },
  ]);
  if (hasUnseenClash(clashes, input.seenClashes)) return { saved: false, clashes };

  await refuseAsHandled(() =>
    runCommand(
      db,
      {
        applicationId: interview.applicationId,
        actor: { type: "STAFF", staff },
        expectedSeq: null,
        idempotencyKey: null,
        meta,
      },
      "RESCHEDULE_INTERVIEW",
      outbox,
      {
        isRetry: async () => false,
        write: async (tx) => {
          await refuseUnlessLive(tx, interview.applicationId, input.interviewId);
          const id = randomUUID();
          await insertInterviews(tx, [
            {
              id,
              applicationId: interview.applicationId,
              sequence: interview.sequence + 1,
              mode: interview.mode,
              startsAt: at,
              interviewerStaffId: input.interviewerStaffId,
              ...where,
              message: input.message ?? null,
              createdByStaffId: staff.id,
            },
          ]);
          return COMMAND_PAYLOADS.RESCHEDULE_INTERVIEW.parse({
            payloadVersion: 1,
            interviewId: id,
          });
        },
      },
    ),
  );
  return { saved: true, scheduled: 1, skipped: [] };
}

export async function recordOutcome(
  db: Database,
  staff: StaffContext,
  input: RecordOutcomeInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  const found = await findInterviewForStaff(db, input.interviewId, staff.schoolKeys);
  if (!found) throw new NotFoundError("No such interview.");
  if (found.interview.startsAt.getTime() > Date.now()) {
    throw new NotStartedError("The interview has not started yet.");
  }
  const command = input.outcome === "ATTENDED" ? "RECORD_ATTENDED" : "RECORD_NO_SHOW";
  const payload = COMMAND_PAYLOADS[command].parse({
    payloadVersion: 1,
    ...(input.message === undefined ? {} : { message: input.message }),
  });
  const { applicationId } = found.interview;

  await refuseAsHandled(() =>
    runCommand(
      db,
      {
        applicationId,
        actor: { type: "STAFF", staff },
        expectedSeq: null,
        idempotencyKey: input.idempotencyKey,
        meta,
      },
      command,
      outbox,
      {
        isRetry: async (earlier) => earlier.command === command,
        write: async (tx) => {
          await refuseUnlessLive(tx, applicationId, input.interviewId);
          await insertOutcome(tx, {
            interviewId: input.interviewId,
            outcome: input.outcome,
            recordedByStaffId: staff.id,
          }).catch((error: unknown) => {
            if (isUniqueViolation(error)) {
              throw new AlreadyHandledError("This interview was already recorded.");
            }
            throw error;
          });
          return payload;
        },
      },
    ),
  );
}

async function refuseUnlessLive(tx: Transaction, applicationId: string, interviewId: string) {
  if ((await findLiveInterviewId(tx, applicationId)) !== interviewId) {
    throw new AlreadyHandledError("This interview was already changed or recorded.");
  }
}

/** The stage moved on under the request: someone else got there first. */
async function refuseAsHandled(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof IllegalTransitionError) {
      throw new AlreadyHandledError("This interview was already changed or recorded.");
    }
    throw error;
  }
}

function schoolKeyOf({ schoolKey }: { schoolKey: string }): SchoolKey {
  if (!isSchoolKey(schoolKey)) throw new Error(`Unknown school ${schoolKey}.`);
  return schoolKey;
}
