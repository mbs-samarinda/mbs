import {
  COMMAND_PAYLOADS,
  PAYMENT_QUEUE_PAGE_SIZE,
  ProofFile,
  type ApplicationCommand,
  type ApplicationStage,
  type PaymentPurpose,
  type BeginUploadInput,
  type DecideProofInput,
  type ListWaitingProofsInput,
  type PaymentPage,
  type ProofToReview,
  type SendProofInput,
  type SignedUpload,
  type WaitingProofPage,
} from "@mbs/api-contract";
import type { Database } from "@mbs/db";
import { isSchoolKey } from "@mbs/school-config";

import {
  AlreadyHandledError,
  ForbiddenError,
  IllegalTransitionError,
  NotFoundError,
} from "../../errors.ts";
import { findCycleById } from "../admission/repository.ts";
import { runCommand, type RequestMeta } from "../application/service.ts";
import { familyStage } from "../application/stages.ts";
import { appendAuditLog } from "../audit.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { KEY_PREFIXES, proofProblem, type Files } from "../files/service.ts";
import type { OutboxSettings } from "../notification/outbox.ts";
import { loadPartStates } from "../reregistration/parts.ts";
import {
  countAttemptsUpTo,
  findNewestPayment,
  findPaymentForStaff,
  insertPayment,
  insertReview,
  listAttempts,
  listWaitingProofs,
  lockPaymentForReview,
  loadApplicationForPayment,
} from "./repository.ts";

/** From the accepted result on, the fee a family pays is the registrasi ulang one. */
function purposeOf(stage: ApplicationStage): PaymentPurpose {
  return stage === "REREGISTRATION" || stage === "ENROLLED" ? "REREGISTRATION" : "REGISTRATION";
}

const COMMANDS = {
  REGISTRATION: {
    send: "UPLOAD_PAYMENT_PROOF",
    APPROVED: "APPROVE_PAYMENT",
    REJECTED: "REJECT_PAYMENT",
  },
  REREGISTRATION: {
    send: "UPLOAD_REREGISTRATION_PROOF",
    APPROVED: "APPROVE_REREGISTRATION_PAYMENT",
    REJECTED: "REJECT_REREGISTRATION_PAYMENT",
  },
} as const satisfies Record<
  PaymentPurpose,
  { send: ApplicationCommand; APPROVED: ApplicationCommand; REJECTED: ApplicationCommand }
>;

type Payable = {
  id: string;
  stage: ApplicationStage;
  registrationFee: number;
  reregistrationFee: number | null;
};

/** What is owed and whether a proof may go now. The stage decides for registration, the part for registrasi ulang. */
async function owed(db: Database, application: Payable) {
  const purpose = purposeOf(application.stage);
  if (purpose === "REGISTRATION") {
    return {
      purpose,
      amountDue: application.registrationFee,
      canSend: application.stage === "PAYMENT_DUE",
    };
  }
  const parts = await loadPartStates(db, application.id);
  return {
    purpose,
    amountDue: application.reregistrationFee,
    canSend:
      application.stage === "REREGISTRATION" &&
      (parts.PAYMENT === "DUE" || parts.PAYMENT === "RETURNED"),
  };
}

export async function loadPaymentPage(
  db: Database,
  files: Files,
  family: { userId: string },
  applicationId: string,
): Promise<PaymentPage> {
  const application = await mine(db, applicationId, family.userId);
  const due = await owed(db, application);
  const [cycle, attempts] = await Promise.all([
    findCycleById(db, application.admissionCycleId),
    listAttempts(db, application.id, due.purpose),
  ]);
  const account =
    cycle?.bankName && cycle.bankAccountNumber && cycle.bankAccountHolder
      ? {
          bankName: cycle.bankName,
          accountNumber: cycle.bankAccountNumber,
          accountHolder: cycle.bankAccountHolder,
        }
      : null;

  return {
    applicationId: application.id,
    childName: application.childName,
    registrationNumber: application.registrationNumber,
    schoolKey: schoolKeyOf(application),
    stage: familyStage(application.stage),
    ...due,
    account,
    attempts: await Promise.all(
      attempts.toReversed().map(async (attempt) => ({
        id: attempt.id,
        amountDue: attempt.amountDue,
        sentAt: attempt.sentAt.toISOString(),
        file: ProofFile.parse({ contentType: attempt.contentType, byteSize: attempt.byteSize }),
        url: await files.signDownload(attempt),
        decision: attempt.decision,
        reason: attempt.reason,
      })),
    ),
  };
}

export async function beginProofUpload(
  db: Database,
  files: Files,
  family: { userId: string },
  input: BeginUploadInput,
): Promise<SignedUpload> {
  const application = await mine(db, input.applicationId, family.userId);
  if (!(await owed(db, application)).canSend) {
    throw new AlreadyHandledError("This application is not waiting for a payment.");
  }
  const problem = proofProblem(input);
  if (problem) throw new ForbiddenError(`A receipt is refused for its ${problem.toLowerCase()}.`);

  return files.beginUpload({
    prefix: KEY_PREFIXES.PAYMENT_PROOF,
    applicationId: application.id,
    userId: family.userId,
    contentType: input.contentType,
    byteSize: input.byteSize,
    sha256: input.sha256,
  });
}

export async function sendProof(
  db: Database,
  files: Files,
  family: { userId: string },
  input: SendProofInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  const application = await mine(db, input.applicationId, family.userId);
  const { purpose, amountDue } = await owed(db, application);
  if (amountDue === null) {
    throw new AlreadyHandledError("The school has not set this fee yet.");
  }
  const command = COMMANDS[purpose].send;
  await runCommand(
    db,
    {
      applicationId: input.applicationId,
      actor: { type: "FAMILY", userId: family.userId },
      expectedSeq: null,
      idempotencyKey: input.idempotencyKey,
      meta,
    },
    command,
    outbox,
    {
      isRetry: async (earlier) => earlier.command === command,
      write: async (tx, locked) => {
        const file = await files.completeUpload(tx, {
          token: input.token,
          applicationId: locked.id,
          userId: family.userId,
        });
        await insertPayment(tx, {
          applicationId: locked.id,
          purpose,
          amountDue,
          method: "BANK_TRANSFER",
          fileId: file.id,
          createdByUserId: family.userId,
        });
        return COMMAND_PAYLOADS[command].parse({ payloadVersion: 1 });
      },
    },
  );
}

export async function listProofQueue(
  db: Database,
  staff: StaffContext,
  input: ListWaitingProofsInput,
): Promise<WaitingProofPage> {
  const { rows, total, carried } = await listWaitingProofs(db, staff.schoolKeys, input.page);
  return {
    rows: rows.map((row) => ({
      paymentId: row.paymentId,
      purpose: row.purpose,
      applicationId: row.applicationId,
      childName: row.childName,
      registrationNumber: row.registrationNumber,
      schoolKey: schoolKeyOf(row),
      amountDue: row.amountDue,
      sentAt: row.sentAt.toISOString(),
      attempt: row.attempt,
      pastCycle: row.pastCycle,
    })),
    total,
    carried,
    page: input.page,
    pageSize: PAYMENT_QUEUE_PAGE_SIZE,
  };
}

export async function openProof(
  db: Database,
  files: Files,
  staff: StaffContext,
  paymentId: string,
  meta: RequestMeta,
): Promise<ProofToReview> {
  const found = await db.transaction(async (tx) => {
    const row = await findPaymentForStaff(tx, paymentId, staff.schoolKeys);
    if (!row) throw new NotFoundError("No such payment.");
    const attempt = await countAttemptsUpTo(tx, row.payment);
    await appendAuditLog(tx, {
      actorType: "STAFF",
      actorId: staff.id,
      action: "file.viewed",
      entityType: "application",
      entityId: row.payment.applicationId,
      metadata: { paymentId: row.payment.id, fileId: row.payment.fileId },
      ...meta,
    });
    return { row, attempt };
  });

  const { row, attempt } = found;
  return {
    paymentId: row.payment.id,
    purpose: row.payment.purpose,
    applicationId: row.payment.applicationId,
    childName: row.childName,
    registrationNumber: row.registrationNumber,
    schoolKey: schoolKeyOf(row),
    guardianName: row.guardianName,
    amountDue: row.payment.amountDue,
    sentAt: row.payment.createdAt.toISOString(),
    attempt,
    file: ProofFile.parse(row.file),
    url: await files.signDownload(row.file),
    urlExpiresInSeconds: files.downloadUrlSeconds,
    decided: row.decided,
    canDecide: staff.role !== "PRINCIPAL",
  };
}

export async function decideProof(
  db: Database,
  staff: StaffContext,
  input: DecideProofInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  const found = await findPaymentForStaff(db, input.paymentId, staff.schoolKeys);
  if (!found) throw new NotFoundError("No such payment.");

  const command = COMMANDS[found.payment.purpose][input.decision];
  const payload = COMMAND_PAYLOADS[command].parse({
    payloadVersion: 1,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });

  try {
    await runCommand(
      db,
      {
        applicationId: found.payment.applicationId,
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
          const locked = await lockPaymentForReview(tx, input.paymentId);
          if (!locked || locked.decided) {
            throw new AlreadyHandledError("This proof was already decided.");
          }
          const newest = await findNewestPayment(
            tx,
            locked.payment.applicationId,
            locked.payment.purpose,
          );
          if (newest?.id !== input.paymentId) {
            throw new AlreadyHandledError("A newer proof replaced this one.");
          }
          await insertReview(tx, {
            paymentId: input.paymentId,
            decision: input.decision,
            reason: input.decision === "REJECTED" ? (input.reason ?? null) : null,
            reviewedByStaffId: staff.id,
          });
          return payload;
        },
      },
    );
  } catch (error) {
    if (error instanceof IllegalTransitionError) {
      throw new AlreadyHandledError("This proof was already decided.");
    }
    throw error;
  }
}

async function mine(db: Database, applicationId: string, userId: string) {
  const found = await loadApplicationForPayment(db, applicationId, userId);
  if (!found) throw new NotFoundError("No such application.");
  return found;
}

function schoolKeyOf({ schoolKey }: { schoolKey: string }) {
  if (!isSchoolKey(schoolKey)) throw new Error(`Unknown school ${schoolKey}.`);
  return schoolKey;
}
