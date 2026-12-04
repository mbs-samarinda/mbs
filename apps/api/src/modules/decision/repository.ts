import {
  DECISION_PAGE_SIZE,
  type Decision,
  type DecisionTab,
  type SchoolKey,
} from "@mbs/api-contract";
import { schema, type Database, type Transaction } from "@mbs/db";
import { and, asc, count, eq, gt, inArray, sql, type SQL } from "drizzle-orm";

import {
  currentCycleId,
  inCommitteeScope,
  pastCycleName,
} from "../application/committee-repository.ts";
import { TRANSITIONS } from "../application/stages.ts";

type Reader = Database | Transaction;

const {
  admissionCycles,
  applicationDocumentRequirements,
  applicationDocuments,
  applicationEvents,
  applications,
  documentReviews,
  interviewOutcomes,
  interviews,
  notifications,
  schoolAdmissionSettings,
  schools,
  staffUsers,
} = schema;

const RESULT_TEMPLATES = [
  TRANSITIONS.PUBLISH_ACCEPTED.notification,
  TRANSITIONS.PUBLISH_NOT_ACCEPTED.notification,
];

const newestDecision = sql<Decision | null>`(
  select ${applicationEvents.payload}->>'decision' from ${applicationEvents}
  where ${applicationEvents.applicationId} = ${applications.id}
    and ${applicationEvents.command} = 'DECIDE'
  order by ${applicationEvents.seq} desc
  limit 1
)`;

const publishedAt = sql<Date | null>`(
  select ${applicationEvents.createdAt} from ${applicationEvents}
  where ${applicationEvents.applicationId} = ${applications.id}
    and ${applicationEvents.command} in ('PUBLISH_ACCEPTED', 'PUBLISH_NOT_ACCEPTED')
  limit 1
)`;

const isPublished = sql<boolean>`(${publishedAt} is not null)`;

const onBoard = sql`(${applications.stage} in ('INTERVIEWED', 'DECIDED') or ${isPublished})`;

const TABS: Record<DecisionTab, SQL> = {
  UNDECIDED: sql`${applications.stage} = 'INTERVIEWED'`,
  ACCEPTED: sql`${newestDecision} = 'ACCEPTED'`,
  NOT_ACCEPTED: sql`${newestDecision} = 'NOT_ACCEPTED'`,
};

const newestProfile = (column: string) =>
  sql<string>`(
    select ${schema.applicantProfileVersions.data}->>${sql.raw(`'${column}'`)}
    from ${schema.applicantProfileVersions}
    where ${schema.applicantProfileVersions.applicationId} = ${applications.id}
    order by ${schema.applicantProfileVersions.version} desc
    limit 1
  )`;

const attended = sql`(
  select ${interviews.id} from ${interviews}
  join ${interviewOutcomes} on ${interviewOutcomes.interviewId} = ${interviews.id}
  where ${interviews.applicationId} = ${applications.id}
    and ${interviewOutcomes.outcome} = 'ATTENDED'
  order by ${interviews.sequence} desc
  limit 1
)`;

const notes = sql`from ${applicationEvents}
  where ${applicationEvents.applicationId} = ${applications.id}
    and ${applicationEvents.command} = 'ADD_NOTE'`;

export async function listBoard(
  db: Database,
  schoolKeys: readonly SchoolKey[],
  tab: DecisionTab,
  page: number,
) {
  const scope = and(inCommitteeScope(schoolKeys), onBoard);
  const rows = db
    .select({
      applicationId: applications.id,
      childName: newestProfile("childFullName"),
      registrationNumber: applications.registrationNumber,
      schoolKey: schools.key,
      pastCycle: pastCycleName,
      interviewedAt: sql<Date | null>`(
        select ${interviews.startsAt} from ${interviews} where ${interviews.id} = ${attended}
      )`.mapWith(applications.createdAt),
      noteCount: sql<number>`(select count(*)::int ${notes})`,
      latestNote: sql<string | null>`(
        select ${applicationEvents.payload}->>'note' ${notes}
        order by ${applicationEvents.seq} desc limit 1
      )`,
      published: isPublished,
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(and(scope, TABS[tab]))
    .orderBy(asc(applications.registrationSeq), asc(schools.key), asc(applications.id))
    .limit(DECISION_PAGE_SIZE)
    .offset((page - 1) * DECISION_PAGE_SIZE);

  const tally = db
    .select({
      undecided: sql<number>`count(*) filter (where ${TABS.UNDECIDED})::int`,
      accepted: sql<number>`count(*) filter (where ${TABS.ACCEPTED})::int`,
      notAccepted: sql<number>`count(*) filter (where ${TABS.NOT_ACCEPTED})::int`,
      published: sql<number>`count(*) filter (where ${isPublished})::int`,
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(scope);

  const emailed = db
    .select({ n: sql<number>`count(distinct ${notifications.applicationId})::int` })
    .from(notifications)
    .innerJoin(applications, eq(applications.id, notifications.applicationId))
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(
      and(
        inCommitteeScope(schoolKeys),
        inArray(notifications.templateKey, RESULT_TEMPLATES),
        eq(notifications.status, "SENT"),
      ),
    );

  const notInterviewed = db
    .select({ n: count() })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .where(
      and(
        inCommitteeScope(schoolKeys),
        inArray(applications.stage, ["INTERVIEW_PENDING", "INTERVIEW_SCHEDULED"]),
      ),
    );

  const cycle = db
    .select({ publishAt: admissionCycles.resultPublishAt })
    .from(admissionCycles)
    .where(sql`${admissionCycles.id} = ${currentCycleId}`);

  const [found, [counts], [sent], [waiting], [current]] = await Promise.all([
    rows,
    tally,
    emailed,
    notInterviewed,
    cycle,
  ]);
  const totals = {
    undecided: counts?.undecided ?? 0,
    accepted: counts?.accepted ?? 0,
    notAccepted: counts?.notAccepted ?? 0,
    published: counts?.published ?? 0,
    emailed: sent?.n ?? 0,
    notInterviewed: waiting?.n ?? 0,
  };
  const total = {
    UNDECIDED: totals.undecided,
    ACCEPTED: totals.accepted,
    NOT_ACCEPTED: totals.notAccepted,
  }[tab];
  return { rows: found, counts: totals, total, publishAt: current?.publishAt ?? null };
}

/** Optional documents are left out, so a child who sent every required one reads as complete. */
const requiredDocuments = sql`from ${applicationDocumentRequirements}
  where ${applicationDocumentRequirements.applicationId} = ${applications.id}
    and ${applicationDocumentRequirements.stage} = 'REGISTRATION'
    and ${applicationDocumentRequirements.required}`;

export async function findForDecision(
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
      stage: applications.stage,
      publishAt: admissionCycles.resultPublishAt,
      publishedAt: sql<Date | null>`${publishedAt}`.mapWith(applications.createdAt),
      interviewStartsAt: interviews.startsAt,
      interviewMode: interviews.mode,
      interviewerName: staffUsers.name,
      documentsTotal: sql<number>`(select count(*)::int ${requiredDocuments})`,
      documentsVerified: sql<number>`(
        select count(*)::int from (
          select distinct on (${applicationDocuments.type})
            ${applicationDocuments.type} as type, ${documentReviews.decision} as decision
          from ${applicationDocuments}
          left join ${documentReviews} on ${documentReviews.documentId} = ${applicationDocuments.id}
          where ${applicationDocuments.applicationId} = ${applications.id}
            and ${applicationDocuments.stage} = 'REGISTRATION'
          order by ${applicationDocuments.type}, ${applicationDocuments.createdAt} desc
        ) newest
        where newest.decision = 'VERIFIED'
          and newest.type in (select ${applicationDocumentRequirements.type} ${requiredDocuments})
      )`,
      documentFixes: sql<number>`(
        select count(*)::int from ${documentReviews}
        join ${applicationDocuments} on ${applicationDocuments.id} = ${documentReviews.documentId}
        where ${applicationDocuments.applicationId} = ${applications.id}
          and ${documentReviews.decision} = 'NEEDS_FIX'
      )`,
    })
    .from(applications)
    .innerJoin(schools, eq(schools.id, applications.schoolId))
    .innerJoin(admissionCycles, eq(admissionCycles.id, applications.admissionCycleId))
    .leftJoin(interviews, sql`${interviews.id} = ${attended}`)
    .leftJoin(staffUsers, eq(staffUsers.id, interviews.interviewerStaffId))
    .where(and(eq(applications.id, applicationId), inCommitteeScope(schoolKeys), onBoard));
  return found ?? null;
}

export async function listCommitteeMoves(db: Reader, applicationId: string) {
  return db
    .select({
      command: applicationEvents.command,
      payload: applicationEvents.payload,
      by: staffUsers.name,
      at: applicationEvents.createdAt,
    })
    .from(applicationEvents)
    .leftJoin(
      staffUsers,
      and(
        eq(applicationEvents.actorType, "STAFF"),
        sql`${staffUsers.id}::text = ${applicationEvents.actorId}`,
      ),
    )
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        inArray(applicationEvents.command, ["ADVANCE_TO_INTERVIEW", "DECIDE"]),
      ),
    )
    .orderBy(asc(applicationEvents.seq));
}

/** By the database's clock, the one the worker publishes by. A carried-over child's cycle is its own. */
export async function isPublishDue(db: Reader, applicationId: string) {
  const [row] = await db
    .select({ due: sql<boolean>`${admissionCycles.resultPublishAt} <= now()` })
    .from(applications)
    .innerJoin(admissionCycles, eq(admissionCycles.id, applications.admissionCycleId))
    .where(eq(applications.id, applicationId));
  return row?.due ?? false;
}

export async function hasPublished(db: Reader, applicationId: string) {
  const [row] = await db
    .select({ published: isPublished })
    .from(applications)
    .where(eq(applications.id, applicationId));
  return row?.published ?? false;
}

export async function listDue(db: Database, limit: number, after: string | null) {
  const rows = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(admissionCycles, eq(admissionCycles.id, applications.admissionCycleId))
    .where(
      and(
        eq(applications.stage, "DECIDED"),
        sql`${admissionCycles.resultPublishAt} <= now()`,
        after === null ? undefined : gt(applications.id, after),
      ),
    )
    .orderBy(asc(applications.id))
    .limit(limit);
  return rows.map((row) => row.id);
}

/**
 * Takes a due application and its newest decision, or nothing when someone
 * else holds it or it has already moved on. A staff member deciding it at that
 * moment holds the lock, and the next run picks it up.
 */
export async function lockDue(tx: Transaction, applicationId: string) {
  const [row] = await tx
    .select({ id: applications.id, decision: newestDecision })
    .from(applications)
    .innerJoin(admissionCycles, eq(admissionCycles.id, applications.admissionCycleId))
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.stage, "DECIDED"),
        sql`${admissionCycles.resultPublishAt} <= now()`,
      ),
    )
    .for("update", { of: applications, skipLocked: true });
  return row ?? null;
}

export type SchoolMessageKind = Decision | "ENROLLED";

const MESSAGE_COLUMNS = {
  ACCEPTED: schoolAdmissionSettings.acceptedInstructions,
  NOT_ACCEPTED: schoolAdmissionSettings.rejectedInstructions,
  ENROLLED: schoolAdmissionSettings.enrolledInstructions,
} satisfies Record<SchoolMessageKind, unknown>;

/** The school's words for this outcome, read when shown, so a fixed typo reaches every family. */
export async function findSchoolMessage(
  db: Reader,
  applicationId: string,
  kind: SchoolMessageKind,
) {
  const column = MESSAGE_COLUMNS[kind];
  const [row] = await db
    .select({ message: column })
    .from(applications)
    .innerJoin(
      schoolAdmissionSettings,
      and(
        eq(schoolAdmissionSettings.admissionCycleId, applications.admissionCycleId),
        eq(schoolAdmissionSettings.schoolId, applications.schoolId),
      ),
    )
    .where(eq(applications.id, applicationId));
  return row?.message?.trim() || null;
}
