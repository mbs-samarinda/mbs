import { INTERVIEW_OUTCOMES } from "@mbs/school-config";
import { z } from "zod";

import { ApplicationStage, COMMAND_PAYLOADS, InterviewMode } from "./application.ts";
import { SchoolKey } from "./schemas.ts";

const At = z.iso.datetime();

export const InterviewOutcome = z.enum(INTERVIEW_OUTCOMES);
export type InterviewOutcome = z.infer<typeof InterviewOutcome>;

export const INTERVIEW_PAGE_SIZE = 50;

/**
 * `TODAY` also holds any earlier interview nobody recorded, so a missed one
 * cannot drop out of every tab.
 */
export const InterviewTab = z.enum(["WAITING", "TODAY", "UPCOMING", "DONE"]);
export type InterviewTab = z.infer<typeof InterviewTab>;

export const ListInterviewsInput = z.object({ tab: InterviewTab, page: z.int().min(1) });
export type ListInterviewsInput = z.infer<typeof ListInterviewsInput>;

export const BookedInterview = z.object({
  id: z.uuid(),
  startsAt: At,
  mode: InterviewMode,
  /** Null only if the interviewer's profile row is missing. */
  interviewerName: z.string().nullable(),
  place: z.string().nullable(),
  link: z.string().nullable(),
  outcome: InterviewOutcome.nullable(),
});
export type BookedInterview = z.infer<typeof BookedInterview>;

export const InterviewDeskRow = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  /** The cycle it registered in, named only when that is not the current one. */
  pastCycle: z.string().nullable(),
  /** What the family chose. Null only for an application that never chose. */
  mode: InterviewMode.nullable(),
  waitingSince: At,
  /** Back in the queue because the child missed the last time. */
  missedBefore: z.boolean(),
  /** Null on `WAITING`. */
  interview: BookedInterview.nullable(),
});
export type InterviewDeskRow = z.infer<typeof InterviewDeskRow>;

export const InterviewCounts = z.object({
  waiting: z.int().nonnegative(),
  today: z.int().nonnegative(),
  upcoming: z.int().nonnegative(),
  done: z.int().nonnegative(),
});
export type InterviewCounts = z.infer<typeof InterviewCounts>;

export const InterviewDeskPage = z.object({
  rows: z.array(InterviewDeskRow),
  total: z.int().nonnegative(),
  counts: InterviewCounts,
  page: z.int().min(1),
  pageSize: z.literal(INTERVIEW_PAGE_SIZE),
});
export type InterviewDeskPage = z.infer<typeof InterviewDeskPage>;

export const InterviewRecord = BookedInterview.extend({
  interviewerStaffId: z.uuid(),
  message: z.string().nullable(),
  /** A newer time took its place before anyone recorded it. */
  replaced: z.boolean(),
  scheduledAt: At,
});
export type InterviewRecord = z.infer<typeof InterviewRecord>;

export const StaffNote = z.object({
  text: z.string(),
  author: z.string().nullable(),
  at: At,
});
export type StaffNote = z.infer<typeof StaffNote>;

export const ApplicationInterviews = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  guardianName: z.string(),
  guardianPhone: z.string(),
  schoolOfOrigin: z.string(),
  mode: InterviewMode.nullable(),
  stage: ApplicationStage,
  /** Newest first. */
  interviews: z.array(InterviewRecord),
  /** Every committee note on the child, oldest first. Never shown to the family. */
  notes: z.array(StaffNote),
  /** False for a principal, and once the interview stage is behind it. */
  canAct: z.boolean(),
});
export type ApplicationInterviews = z.infer<typeof ApplicationInterviews>;

export const Interviewer = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Only schools the caller also covers. The interviewer can take children from these only. */
  schoolKeys: z.array(SchoolKey).min(1),
});
export type Interviewer = z.infer<typeof Interviewer>;

export const BusyInput = z.object({ interviewerStaffId: z.uuid(), date: z.iso.date() });
export type BusyInput = z.infer<typeof BusyInput>;

/** A time the interviewer already holds. The child is named only inside the caller's schools. */
export const BusySlot = z.object({
  applicationId: z.uuid().nullable(),
  startsAt: At,
  childName: z.string().nullable(),
});
export type BusySlot = z.infer<typeof BusySlot>;

export const SeenClash = z.object({ at: At, with: BusySlot.pick({ startsAt: true }) });
export type SeenClash = z.infer<typeof SeenClash>;

const Place = z.string().trim().min(1).max(300);
const Link = z.url({ protocol: /^https?$/ }).max(1000);
const Message = COMMAND_PAYLOADS.RECORD_ATTENDED.shape.message.unwrap();

/** A Samarinda wall-clock time. The server turns it into an instant. */
const When = {
  date: z.iso.date(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  interviewerStaffId: z.uuid(),
  /** Used by every tatap muka application in the request. */
  place: Place.optional(),
  /** Used by every daring application in the request. */
  link: Link.optional(),
  message: Message.optional(),
  /** The server saves only if every clash it finds is one of these. */
  seenClashes: z.array(SeenClash).max(2000),
};

export const ScheduleInterviewsInput = z.object({
  /**
   * The nth child starts `gapMinutes` × n after the start. A skipped child
   * leaves its slot empty, so the others keep the times the screen showed.
   */
  applicationIds: z.array(z.uuid()).min(1).max(200),
  /** From one start to the next. Ignored for one application. */
  gapMinutes: z.int().min(5).max(240),
  ...When,
});
export type ScheduleInterviewsInput = z.infer<typeof ScheduleInterviewsInput>;

export const RescheduleInterviewInput = z.object({
  /** The time being replaced, so a second click or a colleague's change is caught. */
  interviewId: z.uuid(),
  ...When,
});
export type RescheduleInterviewInput = z.infer<typeof RescheduleInterviewInput>;

export const Clash = z.object({
  /** The new time that clashes. */
  at: At,
  /** The time it clashes with. */
  with: BusySlot,
});
export type Clash = z.infer<typeof Clash>;

export const ScheduleResult = z.discriminatedUnion("saved", [
  z.object({ saved: z.literal(false), clashes: z.array(Clash).min(1) }),
  z.object({
    saved: z.literal(true),
    scheduled: z.int().nonnegative(),
    /** Already scheduled by someone else, or no longer waiting. */
    skipped: z.array(z.uuid()),
  }),
]);
export type ScheduleResult = z.infer<typeof ScheduleResult>;

export const MissingWhere = z.object({ field: z.enum(["place", "link"]) });
export type MissingWhere = z.infer<typeof MissingWhere>;

export const RecordOutcomeInput = z.object({
  interviewId: z.uuid(),
  outcome: InterviewOutcome,
  message: Message.optional(),
  idempotencyKey: z.uuid(),
});
export type RecordOutcomeInput = z.infer<typeof RecordOutcomeInput>;
