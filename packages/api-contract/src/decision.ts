import { z } from "zod";

import { InterviewMode } from "./application.ts";
import { Decision } from "./committee.ts";
import { StaffNote } from "./interview.ts";
import { SchoolKey } from "./schemas.ts";

const At = z.iso.datetime();

export const DECISION_PAGE_SIZE = 50;

export const DecisionTab = z.enum(["UNDECIDED", "ACCEPTED", "NOT_ACCEPTED"]);
export type DecisionTab = z.infer<typeof DecisionTab>;

export const ListDecisionsInput = z.object({ tab: DecisionTab, page: z.int().min(1) });
export type ListDecisionsInput = z.infer<typeof ListDecisionsInput>;

export const DecisionRow = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  /** The cycle it registered in, named only when that is not the current one. */
  pastCycle: z.string().nullable(),
  /** Null only for an application moved on without an interview row. */
  interviewedAt: At.nullable(),
  noteCount: z.int().nonnegative(),
  latestNote: z.string().nullable(),
  published: z.boolean(),
});
export type DecisionRow = z.infer<typeof DecisionRow>;

export const DecisionCounts = z.object({
  undecided: z.int().nonnegative(),
  accepted: z.int().nonnegative(),
  notAccepted: z.int().nonnegative(),
  published: z.int().nonnegative(),
  /** Families whose result email went out. A failed send is not counted. */
  emailed: z.int().nonnegative(),
  /** Still waiting for an interview, so not on the board yet. */
  notInterviewed: z.int().nonnegative(),
});
export type DecisionCounts = z.infer<typeof DecisionCounts>;

export const DecisionBoard = z.object({
  rows: z.array(DecisionRow),
  total: z.int().nonnegative(),
  counts: DecisionCounts,
  /** The current cycle's. Null before any cycle has opened. */
  publishAt: At.nullable(),
  page: z.int().min(1),
  pageSize: z.literal(DECISION_PAGE_SIZE),
});
export type DecisionBoard = z.infer<typeof DecisionBoard>;

export const DecisionRecord = z.object({
  decision: Decision,
  by: z.string().nullable(),
  at: At,
});
export type DecisionRecord = z.infer<typeof DecisionRecord>;

export const ApplicationDecision = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  guardianName: z.string(),
  guardianPhone: z.string(),
  schoolOfOrigin: z.string(),
  /** The interview the child attended. */
  interview: z
    .object({ startsAt: At, interviewerName: z.string().nullable(), mode: InterviewMode })
    .nullable(),
  documents: z.object({
    verified: z.int().nonnegative(),
    total: z.int().nonnegative(),
    /** How many times the committee sent a document back. */
    fixes: z.int().nonnegative(),
  }),
  screenedBy: z.string().nullable(),
  screenedAt: At.nullable(),
  notes: z.array(StaffNote),
  /** Newest first. The first one is the decision that counts. */
  decisions: z.array(DecisionRecord),
  /** When the family was told. A published decision never changes. */
  publishedAt: At.nullable(),
  /** This application's own cycle, which for a carried-over child has already passed. */
  publishAt: At,
  /** False for a principal, and once the result is published. */
  canDecide: z.boolean(),
});
export type ApplicationDecision = z.infer<typeof ApplicationDecision>;

export const DecideInput = z.object({
  applicationId: z.uuid(),
  decision: Decision,
  /** The decision the screen showed, so a colleague's change in between is caught. */
  replaces: Decision.nullable(),
  /** The committee saw that the publish time has passed and the family is told at once. */
  publishNow: z.boolean(),
  idempotencyKey: z.uuid(),
});
export type DecideInput = z.infer<typeof DecideInput>;

export const Decided = z.object({ published: z.boolean() });
export type Decided = z.infer<typeof Decided>;
