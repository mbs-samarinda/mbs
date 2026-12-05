import {
  COMMAND_PAYLOADS,
  DECISION_PAGE_SIZE,
  type ApplicationDecision,
  type DecideInput,
  type Decided,
  type DecisionBoard,
  type ListDecisionsInput,
} from "@mbs/api-contract";
import type { Database, Transaction } from "@mbs/db";
import { isSchoolKey, type SchoolKey } from "@mbs/school-config";
import type { FastifyBaseLogger } from "fastify";

import {
  AlreadyHandledError,
  ConflictError,
  ForbiddenError,
  IllegalTransitionError,
  NotFoundError,
  PublishedError,
  PublishTimePassedError,
} from "../../errors.ts";
import { findNewestEventOf } from "../application/repository.ts";
import { runCommand, type Actor, type RequestMeta } from "../application/service.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { listNotesOf } from "../interview/repository.ts";
import type { OutboxSettings } from "../notification/outbox.ts";
import { promiseReregistration } from "../reregistration/repository.ts";
import {
  findForDecision,
  hasPublished,
  isPublishDue,
  listBoard,
  listCommitteeMoves,
  listDue,
  lockDue,
} from "./repository.ts";

const PUBLISHER: Actor = { type: "SYSTEM", job: "publish-results" };

export async function listDecisionBoard(
  db: Database,
  staff: StaffContext,
  input: ListDecisionsInput,
): Promise<DecisionBoard> {
  const board = await listBoard(db, staff.schoolKeys, input.tab, input.page);
  return {
    rows: board.rows.map((row) => ({
      ...row,
      schoolKey: schoolKeyOf(row),
      interviewedAt: row.interviewedAt?.toISOString() ?? null,
    })),
    counts: board.counts,
    total: board.total,
    publishAt: board.publishAt?.toISOString() ?? null,
    page: input.page,
    pageSize: DECISION_PAGE_SIZE,
  };
}

export async function openDecision(
  db: Database,
  staff: StaffContext,
  applicationId: string,
): Promise<ApplicationDecision> {
  const found = await findForDecision(db, applicationId, staff.schoolKeys);
  if (!found) throw new NotFoundError("No such application.");
  const [moves, notes] = await Promise.all([
    listCommitteeMoves(db, applicationId),
    listNotesOf(db, applicationId),
  ]);
  const screening = moves.findLast((move) => move.command === "ADVANCE_TO_INTERVIEW");
  const decisions = moves
    .filter((move) => move.command === "DECIDE")
    .map((move) => ({
      decision: COMMAND_PAYLOADS.DECIDE.parse(move.payload).decision,
      by: move.by,
      at: move.at.toISOString(),
    }))
    .toReversed();

  return {
    applicationId: found.applicationId,
    childName: found.childName,
    registrationNumber: found.registrationNumber,
    schoolKey: schoolKeyOf(found),
    guardianName: found.guardianName,
    guardianPhone: found.guardianPhone,
    schoolOfOrigin: found.schoolOfOrigin,
    interview:
      found.interviewStartsAt && found.interviewMode
        ? {
            startsAt: found.interviewStartsAt.toISOString(),
            mode: found.interviewMode,
            interviewerName: found.interviewerName,
          }
        : null,
    documents: {
      verified: found.documentsVerified,
      total: found.documentsTotal,
      fixes: found.documentFixes,
    },
    screenedBy: screening?.by ?? null,
    screenedAt: screening?.at.toISOString() ?? null,
    notes: notes.map(({ payload, author, at }) => ({
      text: "note" in payload ? payload.note : "",
      author,
      at: at.toISOString(),
    })),
    decisions,
    publishedAt: found.publishedAt?.toISOString() ?? null,
    publishAt: found.publishAt.toISOString(),
    canDecide:
      staff.role !== "PRINCIPAL" &&
      found.publishedAt === null &&
      (found.stage === "INTERVIEWED" || found.stage === "DECIDED"),
  };
}

/**
 * A first decision and a change are both a new DECIDE event. Once the cycle's
 * publish time has passed, the same transaction publishes it, so the family is
 * never left waiting for a result that already exists.
 */
export async function decide(
  db: Database,
  staff: StaffContext,
  input: DecideInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
): Promise<Decided> {
  if (staff.role === "PRINCIPAL") throw new ForbiddenError("Not allowed.");
  const payload = COMMAND_PAYLOADS.DECIDE.parse({ payloadVersion: 1, decision: input.decision });

  return db.transaction(async (tx) => {
    let due = false;
    const result = await runCommand(
      tx,
      {
        applicationId: input.applicationId,
        actor: { type: "STAFF", staff },
        expectedSeq: null,
        idempotencyKey: input.idempotencyKey,
        meta,
      },
      "DECIDE",
      outbox,
      {
        isRetry: async (earlier) =>
          earlier.command === "DECIDE" &&
          COMMAND_PAYLOADS.DECIDE.parse(earlier.payload).decision === input.decision,
        write: async (inner, application) => {
          const newest = await findNewestEventOf(inner, application.id, "DECIDE");
          const shown = newest ? COMMAND_PAYLOADS.DECIDE.parse(newest.payload).decision : null;
          if (shown !== input.replaces || shown === input.decision) {
            throw new ConflictError("This decision changed since it was loaded.");
          }
          due = await isPublishDue(inner, application.id);
          if (due && !input.publishNow) {
            throw new PublishTimePassedError("The publish time has passed.");
          }
          return payload;
        },
      },
    ).catch(async (error: unknown) => {
      if (!(error instanceof IllegalTransitionError)) throw error;
      if (await hasPublished(tx, input.applicationId)) {
        throw new PublishedError("This result was already published.");
      }
      throw new AlreadyHandledError("This application no longer waits for a decision.");
    });

    if (result.replayed) return { published: await hasPublished(tx, input.applicationId) };
    return { published: due && (await publishOne(tx, input.applicationId, outbox)) };
  });
}

async function publishOne(tx: Transaction, applicationId: string, outbox: OutboxSettings) {
  const locked = await lockDue(tx, applicationId);
  if (!locked?.decision) return false;
  const command = locked.decision === "ACCEPTED" ? "PUBLISH_ACCEPTED" : "PUBLISH_NOT_ACCEPTED";
  const payload = COMMAND_PAYLOADS[command].parse({ payloadVersion: 1 });
  await runCommand(
    tx,
    { applicationId, actor: PUBLISHER, expectedSeq: null, idempotencyKey: null },
    command,
    outbox,
    {
      isRetry: async () => false,
      write: async (inner, application) => {
        if (command === "PUBLISH_ACCEPTED") await promiseReregistration(inner, application);
        return payload;
      },
    },
  );
  return true;
}

const PUBLISH_BATCH = 100;
const FAILED_REST_MS = 5 * 60_000;

/**
 * Publishes every decided application whose cycle has reached its publish time.
 * Each application is its own transaction and leaves DECIDED when it commits,
 * so a second run finds nothing and a run that dies halfway is finished by the
 * next one. One that fails is logged and rests a few minutes, so it neither
 * holds back the others nor fills the log on every tick.
 */
export function createResultPublisher(
  db: Database,
  outbox: OutboxSettings,
  log: Pick<FastifyBaseLogger, "error">,
) {
  const resting = new Map<string, number>();

  return async (isStopped: () => boolean = () => false) => {
    const now = Date.now();
    for (const [id, until] of resting) if (until <= now) resting.delete(id);
    let published = 0;
    let after: string | null = null;
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const due = await listDue(db, PUBLISH_BATCH, after);
      for (const applicationId of due) {
        if (isStopped()) return published;
        if (resting.has(applicationId)) continue;
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop
          if (await db.transaction((tx) => publishOne(tx, applicationId, outbox))) published += 1;
        } catch (error) {
          resting.set(applicationId, now + FAILED_REST_MS);
          log.error(
            { applicationId, errorClass: error instanceof Error ? error.name : typeof error },
            "publishing a result failed",
          );
        }
      }
      if (due.length < PUBLISH_BATCH) return published;
      after = due.at(-1)!;
    }
  };
}

function schoolKeyOf({ schoolKey }: { schoolKey: string }): SchoolKey {
  if (!isSchoolKey(schoolKey)) throw new Error(`Unknown school ${schoolKey}.`);
  return schoolKey;
}
