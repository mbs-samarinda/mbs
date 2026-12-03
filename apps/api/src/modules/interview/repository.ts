import { INTERVIEW_PAGE_SIZE, type InterviewTab, type SchoolKey } from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { INTERVIEW_MINUTES } from "@mbs/school-config";
import { and, asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";

import { inCommitteeScope, pastCycleName } from "../application/committee-repository.ts";

type Reader = Database | Transaction;

const {
  applicantProfileVersions,
  applicationEvents,
  applications,
  interviewOutcomes,
  interviews,
  schools,
  staffSchoolAccess,
  staffUsers,
} = schema;

const newestProfile = (column: string) =>
  sql<string>`(
    select ${applicantProfileVersions.data}->>${sql.raw(`'${column}'`)}
    from ${applicantProfileVersions}
    where ${applicantProfileVersions.applicationId} = ${applications.id}
    order by ${applicantProfileVersions.version} desc
    limit 1
  )`;

/** No newer time was given after it. */
const isNewest = sql`not exists (
  select 1 from ${interviews} later
  where later.application_id = ${interviews.applicationId}
    and later.sequence > ${interviews.sequence}
)`;

/**
 * Still ahead of the family and the committee: the newest time, nothing
 * recorded, and the application still waiting for it. A withdrawn child's
 * last time is not live.
 */
const isLive = and(
  isNewest,
  sql`${interviewOutcomes.id} is null`,
  eq(applications.stage, "INTERVIEW_SCHEDULED"),
)!;

// Samarinda's day, whatever the server's clock zone. It never shifts.
const todayStarts = sql`(date_trunc('day', now() at time zone 'Asia/Makassar') at time zone 'Asia/Makassar')`;
const tomorrowStarts = sql`(${todayStarts} + interval '1 day')`;

const TABS: Record<Exclude<InterviewTab, "WAITING">, { where: SQL; order: SQL[] }> = {
  TODAY: {
    where: sql`((${isLive} and ${interviews.startsAt} < ${tomorrowStarts})
      or (${interviewOutcomes.id} is not null and ${interviews.startsAt} >= ${todayStarts}
          and ${interviews.startsAt} < ${tomorrowStarts}))`,
    order: [asc(interviews.startsAt), asc(interviews.id)],
  },
  UPCOMING: {
    where: and(isLive, sql`${interviews.startsAt} >= ${tomorrowStarts}`)!,
    order: [asc(interviews.startsAt), asc(interviews.id)],
  },
  DONE: {
    where: sql`${interviewOutcomes.id} is not null`,
    order: [desc(interviewOutcomes.createdAt), desc(interviews.id)],
  },
};

const missedBefore = sql<boolean>`exists (
  select 1 from ${interviews} missed
  join ${interviewOutcomes} missed_outcome on missed_outcome.interview_id = missed.id
  where missed.application_id = ${applications.id} and missed_outcome.outcome = 'NO_SHOW'
)`;

const rowFields = {
  applicationId: applications.id,
  childName: newestProfile("childFullName"),
  registrationNumber: applications.registrationNumber,
  schoolKey: schools.key,
  pastCycle: pastCycleName,
  mode: applications.interviewMode,
  waitingSince: applications.stageChangedAt,
  missedBefore,
};

const bookedFields = {
  id: interviews.id,
  startsAt: interviews.startsAt,
  mode: interviews.mode,
  interviewerName: staffUsers.name,
  place: interviews.place,
  link: interviews.link,
  outcome: interviewOutcomes.outcome,
};

export async function listDesk(
  db: Database,
  schoolKeys: readonly SchoolKey[],
  tab: InterviewTab,
  page: number,
) {
  const scope = inCommitteeScope(schoolKeys);
  const waiting = and(scope, eq(applications.stage, "INTERVIEW_PENDING"));
  const offset = (page - 1) * INTERVIEW_PAGE_SIZE;

  const countWaiting = db
    .select({ n: count() })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(waiting);
  const countTab = (where: SQL) =>
    db
      .select({ n: count() })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(schools, eq(schools.id, applications.schoolId))
      .leftJoin(interviewOutcomes, eq(interviewOutcomes.interviewId, interviews.id))
      .where(and(scope, where));

  const rows =
    tab === "WAITING"
      ? db
          .select({ ...rowFields, interview: sql<null>`null` })
          .from(applications)
          .innerJoin(schools, eq(schools.id, applications.schoolId))
          .where(waiting)
          .orderBy(asc(applications.stageChangedAt), asc(applications.id))
          .limit(INTERVIEW_PAGE_SIZE)
          .offset(offset)
      : db
          .select({ ...rowFields, interview: bookedFields })
          .from(interviews)
          .innerJoin(applications, eq(applications.id, interviews.applicationId))
          .innerJoin(schools, eq(schools.id, applications.schoolId))
          .leftJoin(interviewOutcomes, eq(interviewOutcomes.interviewId, interviews.id))
          .leftJoin(staffUsers, eq(staffUsers.id, interviews.interviewerStaffId))
          .where(and(scope, TABS[tab].where))
          .orderBy(...TABS[tab].order)
          .limit(INTERVIEW_PAGE_SIZE)
          .offset(offset);

  const [found, [w], [t], [u], [d]] = await Promise.all([
    rows,
    countWaiting,
    countTab(TABS.TODAY.where),
    countTab(TABS.UPCOMING.where),
    countTab(TABS.DONE.where),
  ]);
  const counts = { waiting: w?.n ?? 0, today: t?.n ?? 0, upcoming: u?.n ?? 0, done: d?.n ?? 0 };
  const total = {
    WAITING: counts.waiting,
    TODAY: counts.today,
    UPCOMING: counts.upcoming,
    DONE: counts.done,
  }[tab];
  return { rows: found, counts, total };
}

export async function findApplicationForDesk(
  db: Reader,
  applicationId: string,
  schoolKeys: readonly SchoolKey[],
) {
  const [found] = await db
    .select({
      applicationId: applications.id,
      childName: newestProfile("childFullName"),
      guardianName: newestProfile("guardianName"),
      guardianPhone: newestProfile("guardianPhone"),
      schoolOfOrigin: newestProfile("schoolOfOrigin"),
      registrationNumber: applications.registrationNumber,
      schoolKey: schools.key,
      mode: applications.interviewMode,
      stage: applications.stage,
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(and(eq(applications.id, applicationId), inCommitteeScope(schoolKeys)));
  return found ?? null;
}

/** Newest first. */
export async function listInterviewsOf(db: Reader, applicationId: string) {
  return db
    .select({
      ...bookedFields,
      interviewerStaffId: interviews.interviewerStaffId,
      message: interviews.message,
      sequence: interviews.sequence,
      scheduledAt: interviews.createdAt,
    })
    .from(interviews)
    .leftJoin(interviewOutcomes, eq(interviewOutcomes.interviewId, interviews.id))
    .leftJoin(staffUsers, eq(staffUsers.id, interviews.interviewerStaffId))
    .where(eq(interviews.applicationId, applicationId))
    .orderBy(desc(interviews.sequence));
}

/** Oldest first. */
export async function listNotesOf(db: Reader, applicationId: string) {
  return db
    .select({
      payload: applicationEvents.payload,
      author: staffUsers.name,
      at: applicationEvents.createdAt,
    })
    .from(applicationEvents)
    .leftJoin(staffUsers, sql`${staffUsers.id}::text = ${applicationEvents.actorId}`)
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        eq(applicationEvents.command, "ADD_NOTE"),
      ),
    )
    .orderBy(asc(applicationEvents.seq));
}

/** Active staff who share a school with the caller, by name. */
export async function listInterviewers(db: Reader, schoolKeys: readonly SchoolKey[]) {
  return db
    .selectDistinct({ id: staffUsers.id, name: staffUsers.name })
    .from(staffUsers)
    .innerJoin(staffSchoolAccess, eq(staffSchoolAccess.staffId, staffUsers.id))
    .innerJoin(schools, eq(schools.id, staffSchoolAccess.schoolId))
    .where(and(eq(staffUsers.isActive, true), inArray(schools.key, [...schoolKeys])))
    .orderBy(asc(staffUsers.name), asc(staffUsers.id));
}

export async function isActiveStaff(db: Reader, staffId: string) {
  const [found] = await db
    .select({ id: staffUsers.id })
    .from(staffUsers)
    .where(and(eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)));
  return found !== undefined;
}

/**
 * The interviewer's live times between two instants, widened by one interview
 * on each side so a clash at the edge is seen. A child outside the caller's
 * schools stays unnamed.
 */
export async function listBusy(
  db: Reader,
  input: {
    interviewerStaffId: string;
    from: Date;
    to: Date;
    schoolKeys: readonly SchoolKey[];
    except: readonly string[];
  },
) {
  const margin = sql`make_interval(mins => ${INTERVIEW_MINUTES})`;
  const readable = inCommitteeScope(input.schoolKeys);
  return db
    .select({
      applicationId: sql<string | null>`case when ${readable} then ${applications.id} end`,
      startsAt: interviews.startsAt,
      childName: sql<
        string | null
      >`case when ${readable} then ${newestProfile("childFullName")} end`,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .leftJoin(interviewOutcomes, eq(interviewOutcomes.interviewId, interviews.id))
    .where(
      and(
        eq(interviews.interviewerStaffId, input.interviewerStaffId),
        sql`${interviews.startsAt} > ${input.from.toISOString()}::timestamptz - ${margin}`,
        sql`${interviews.startsAt} < ${input.to.toISOString()}::timestamptz + ${margin}`,
        isLive,
        ...(input.except.length > 0
          ? [sql`${interviews.applicationId} not in ${[...input.except]}`]
          : []),
      ),
    )
    .orderBy(asc(interviews.startsAt));
}

/**
 * Locks the applications a request is about, in id order so two requests over
 * the same children wait for each other instead of deadlocking.
 */
export async function lockForScheduling(
  tx: Transaction,
  applicationIds: readonly string[],
  schoolKeys: readonly SchoolKey[],
) {
  return tx
    .select({
      id: applications.id,
      stage: applications.stage,
      lastEventSeq: applications.lastEventSeq,
      registrationNumber: applications.registrationNumber,
      interviewMode: applications.interviewMode,
      schoolKey: schools.key,
      childName: newestProfile("childFullName"),
      nextSequence: sql<number>`(
        select coalesce(max(${interviews.sequence}), 0)::int + 1 from ${interviews}
        where ${interviews.applicationId} = ${applications.id}
      )`,
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(and(inArray(applications.id, [...applicationIds]), inCommitteeScope(schoolKeys)))
    .orderBy(asc(applications.id))
    .for("update", { of: applications });
}

export async function insertInterviews(tx: Transaction, rows: (typeof interviews.$inferInsert)[]) {
  return tx.insert(interviews).values(rows).returning();
}

export async function insertOutcome(tx: Transaction, row: typeof interviewOutcomes.$inferInsert) {
  await tx.insert(interviewOutcomes).values(row);
}

/** The interview, its application's school and whether it is the one that counts. */
export async function findInterviewForStaff(
  db: Reader,
  interviewId: string,
  schoolKeys: readonly SchoolKey[],
) {
  const [found] = await db
    .select({
      interview: interviews,
      schoolKey: schools.key,
      stage: applications.stage,
      newest: sql<boolean>`${isNewest}`,
      recorded: sql<boolean>`${interviewOutcomes.id} is not null`,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .leftJoin(interviewOutcomes, eq(interviewOutcomes.interviewId, interviews.id))
    .where(and(eq(interviews.id, interviewId), inCommitteeScope(schoolKeys)));
  return found ?? null;
}

/** What a calendar file and the family's page need about one interview. */
export async function loadForFamily(db: Reader, interviewId: string) {
  const [found] = await db
    .select({
      applicationId: interviews.applicationId,
      sequence: interviews.sequence,
      startsAt: interviews.startsAt,
      scheduledAt: interviews.createdAt,
      mode: interviews.mode,
      place: interviews.place,
      link: interviews.link,
      message: interviews.message,
      childName: newestProfile("childFullName"),
      schoolKey: schools.key,
      registrationNumber: applications.registrationNumber,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(eq(interviews.id, interviewId));
  return found ?? null;
}

/** The newest interview, when the application is still waiting for it. */
export async function findLiveInterviewId(db: Reader, applicationId: string) {
  const [found] = await db
    .select({ id: interviews.id })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .leftJoin(interviewOutcomes, eq(interviewOutcomes.interviewId, interviews.id))
    .where(and(eq(interviews.applicationId, applicationId), isLive));
  return found?.id ?? null;
}
