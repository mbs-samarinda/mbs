import {
  COMMAND_PAYLOADS,
  DeskStage,
  DOCUMENT_QUEUE_PAGE_SIZE,
  DocumentFile,
  type ApplicationCommand,
  type ApplicationStage,
  type DocumentStage,
  type ApplicationToReview,
  type BeginDocumentUploadInput,
  type ChooseInterviewModeInput,
  type DocumentsPage,
  type DocumentToReview,
  type DocumentType,
  type EarlierUpload,
  type FamilyDocument,
  type ListWaitingDocumentsInput,
  type SaveDocumentInput,
  type ScreenApplicationInput,
  type SendDocumentResultInput,
  type SignedUpload,
  type SubmitDocumentsInput,
  type WaitingApplicationPage,
} from "@mbs/api-contract";
import type { Database, Transaction } from "@mbs/db";
import {
  DOCUMENT_CONTENT_TYPES,
  DOCUMENT_LABELS,
  DOCUMENT_MAX_BYTES,
  isSchoolKey,
} from "@mbs/school-config";

import {
  AlreadyHandledError,
  ConflictError,
  DocumentsIncompleteError,
  ForbiddenError,
  IllegalTransitionError,
  isUniqueViolation,
  NotFoundError,
} from "../../errors.ts";
import { runCommand, type RequestMeta } from "../application/service.ts";
import { familyStage } from "../application/stages.ts";
import { appendAuditLog } from "../audit.ts";
import type { StaffContext } from "../auth/authorization.ts";
import { KEY_PREFIXES, type Files } from "../files/service.ts";
import type { OutboxSettings } from "../notification/outbox.ts";
import { loadPartStates } from "../reregistration/parts.ts";
import {
  findApplicationForStaff,
  insertDocument,
  insertDocumentReview,
  listRequirements,
  listUploads,
  listWaitingApplications,
  loadApplicationForFamily,
  lockDocumentsForReview,
  type Upload,
} from "./repository.ts";

/** From the accepted result on, the documents a family deals with are the registrasi ulang ones. */
function roundOf(stage: ApplicationStage): DocumentStage {
  return stage === "REREGISTRATION" || stage === "ENROLLED" ? "REREGISTRATION" : "REGISTRATION";
}

const COMMANDS = {
  REGISTRATION: {
    send: "SUBMIT_DOCUMENTS",
    fix: "REQUEST_DOCUMENT_FIX",
    verify: "VERIFY_DOCUMENTS",
  },
  REREGISTRATION: {
    send: "SUBMIT_REREGISTRATION",
    fix: "REQUEST_REREGISTRATION_FIX",
    verify: "VERIFY_REREGISTRATION_DOCUMENTS",
  },
} as const satisfies Record<
  DocumentStage,
  { send: ApplicationCommand; fix: ApplicationCommand; verify: ApplicationCommand }
>;

/** Registration's documents wait on the family by stage. Registrasi ulang's wait by their part. */
async function familyHolds(db: Database, application: { id: string; stage: ApplicationStage }) {
  if (roundOf(application.stage) === "REGISTRATION") return application.stage === "DOCUMENTS_DUE";
  if (application.stage !== "REREGISTRATION") return false;
  const { DOCUMENTS } = await loadPartStates(db, application.id);
  return DOCUMENTS === "DUE" || DOCUMENTS === "RETURNED";
}

const REASON_MAX = COMMAND_PAYLOADS.REQUEST_DOCUMENT_FIX.shape.reason.maxLength!;

/**
 * Every upload of one type, oldest first. A document's state is read from this
 * list, never stored, so a re-upload can never leave a stale status behind.
 */
function byType(uploads: readonly Upload[]) {
  const grouped = new Map<string, Upload[]>();
  for (const upload of uploads) {
    const list = grouped.get(upload.type) ?? [];
    list.push(upload);
    grouped.set(upload.type, list);
  }
  return grouped;
}

/**
 * The newest upload the committee has decided. Everything after it is what the
 * family has sent since, which can be more than one file: a family may replace
 * its photo twice before pressing Kirim.
 */
function lastDecided(list: readonly Upload[]) {
  return list.findLast((upload) => upload.decision !== null);
}

/** The fix request still on screen: the one the family is answering. */
function earlier(list: readonly Upload[]): EarlierUpload | null {
  const index = list.findLastIndex((upload) => upload.reason !== null);
  const found = list[index];
  if (!found?.reason || !found.reviewedAt || index === list.length - 1) return null;
  return { attempt: index + 1, requestedAt: found.reviewedAt.toISOString(), reason: found.reason };
}

/**
 * A document the committee sent back and has not seen again. It stays reopened
 * however many times the family replaces the file, so the page keeps showing
 * only the fix round and no settled document can be replaced behind the
 * committee's back.
 */
function isReopened(list: readonly Upload[]) {
  return lastDecided(list)?.decision === "NEEDS_FIX";
}

function documentState(
  newest: Upload | undefined,
  familyHoldsIt: boolean,
): FamilyDocument["state"] {
  if (!newest) return "MISSING";
  if (newest.decision === "VERIFIED") return "VERIFIED";
  if (newest.decision === "NEEDS_FIX") return "NEEDS_FIX";
  return familyHoldsIt ? "SAVED" : "SENT";
}

export async function loadDocumentsPage(
  db: Database,
  files: Files,
  family: { userId: string },
  applicationId: string,
): Promise<DocumentsPage> {
  const application = await mine(db, applicationId, family.userId);
  const round = roundOf(application.stage);
  const [requirements, uploads, familyHoldsIt] = await Promise.all([
    listRequirements(db, application.id, round),
    listUploads(db, application.id, round),
    familyHolds(db, application),
  ]);
  const grouped = byType(uploads);

  return {
    applicationId: application.id,
    childName: application.childName,
    registrationNumber: application.registrationNumber,
    schoolKey: schoolKeyOf(application),
    stage: familyStage(application.stage),
    round,
    canSend: familyHoldsIt,
    interviewMode: application.interviewMode,
    documents: await Promise.all(
      requirements.map(async ({ type, required }) => {
        const list = grouped.get(type) ?? [];
        const newest = list.at(-1);
        return {
          type,
          required,
          state: documentState(newest, familyHoldsIt),
          file: newest ? DocumentFile.parse(newest) : null,
          url: newest ? await files.signDownload(newest) : null,
          sentAt: newest?.sentAt.toISOString() ?? null,
          reason: newest?.decision === "NEEDS_FIX" ? newest.reason : null,
          reopened: isReopened(list),
          attempt: list.length,
          previous: earlier(list),
        };
      }),
    ),
  };
}

/**
 * Which types the family may upload right now. After a fix request only the
 * documents the committee reopened are accepted, so an untouched one cannot be
 * replaced behind the committee's back.
 */
async function openTypes(db: Database, applicationId: string, round: DocumentStage) {
  const [requirements, uploads] = await Promise.all([
    listRequirements(db, applicationId, round),
    listUploads(db, applicationId, round),
  ]);
  const grouped = byType(uploads);
  const reopened = requirements.filter(({ type }) => isReopened(grouped.get(type) ?? []));
  const open = reopened.length > 0 ? reopened : requirements;
  return new Set(open.map(({ type }) => type));
}

export async function beginDocumentUpload(
  db: Database,
  files: Files,
  family: { userId: string },
  input: BeginDocumentUploadInput,
): Promise<SignedUpload> {
  const application = await mine(db, input.applicationId, family.userId);
  if (!(await familyHolds(db, application))) {
    throw new AlreadyHandledError("This application is not waiting for documents.");
  }
  if (!(await openTypes(db, application.id, roundOf(application.stage))).has(input.type)) {
    throw new ForbiddenError("This document is not open for upload.");
  }
  const problem = documentProblem(input);
  if (problem) throw new ForbiddenError(`A document is refused for its ${problem.toLowerCase()}.`);

  return files.beginUpload({
    prefix: KEY_PREFIXES.APPLICATION_DOCUMENT,
    applicationId: application.id,
    userId: family.userId,
    contentType: input.contentType,
    byteSize: input.byteSize,
    sha256: input.sha256,
  });
}

/**
 * Saves one upload. It moves no stage: a family can stop halfway and come back,
 * and only `submitDocuments` hands the application over.
 */
export async function saveDocument(
  db: Database,
  files: Files,
  family: { userId: string },
  input: SaveDocumentInput,
) {
  const application = await mine(db, input.applicationId, family.userId);
  if (!(await familyHolds(db, application))) {
    throw new AlreadyHandledError("This application is not waiting for documents.");
  }
  if (!(await openTypes(db, application.id, roundOf(application.stage))).has(input.type)) {
    throw new ForbiddenError("This document is not open for upload.");
  }

  try {
    await db.transaction(async (tx) => {
      const file = await files.completeUpload(tx, {
        token: input.token,
        applicationId: application.id,
        userId: family.userId,
      });
      await insertDocument(tx, {
        applicationId: application.id,
        stage: roundOf(application.stage),
        type: input.type,
        fileId: file.id,
        createdByUserId: family.userId,
      });
    });
  } catch (error) {
    // The token names one object key, and the file and the document are
    // written together. A clash means this exact upload already landed, so a
    // retry after a lost answer saves one document rather than two.
    if (!isUniqueViolation(error)) throw error;
  }
}

export async function chooseInterviewMode(
  db: Database,
  family: { userId: string },
  input: ChooseInterviewModeInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  await runCommand(
    db,
    {
      applicationId: input.applicationId,
      actor: { type: "FAMILY", userId: family.userId },
      expectedSeq: null,
      idempotencyKey: input.idempotencyKey,
      meta,
    },
    "CHANGE_INTERVIEW_MODE",
    outbox,
    {
      isRetry: async (event) => event.command === "CHANGE_INTERVIEW_MODE",
      write: async () =>
        COMMAND_PAYLOADS.CHANGE_INTERVIEW_MODE.parse({ payloadVersion: 1, mode: input.mode }),
    },
  );
}

export async function submitDocuments(
  db: Database,
  family: { userId: string },
  input: SubmitDocumentsInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  const application = await mine(db, input.applicationId, family.userId);
  const round = roundOf(application.stage);
  const [requirements, uploads] = await Promise.all([
    listRequirements(db, application.id, round),
    listUploads(db, application.id, round),
  ]);
  const grouped = byType(uploads);
  const missing: DocumentType[] = [];
  for (const { type, required } of requirements) {
    const newest = grouped.get(type)?.at(-1);
    const open = newest === undefined ? required : newest.decision === "NEEDS_FIX";
    if (open) missing.push(type);
  }
  const modeMissing = round === "REGISTRATION" && application.interviewMode === null;
  if (missing.length > 0 || modeMissing) {
    throw new DocumentsIncompleteError({ missing, modeMissing });
  }

  const command = COMMANDS[round].send;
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
      isRetry: async (event) => event.command === command,
      write: async () => COMMAND_PAYLOADS[command].parse({ payloadVersion: 1 }),
    },
  );
}

export async function listDocumentQueue(
  db: Database,
  staff: StaffContext,
  input: ListWaitingDocumentsInput,
): Promise<WaitingApplicationPage> {
  const { rows, total, carried, screening } = await listWaitingApplications(
    db,
    staff.schoolKeys,
    input.page,
  );
  return {
    rows: rows.map((row) => ({
      applicationId: row.applicationId,
      childName: row.childName,
      registrationNumber: row.registrationNumber,
      schoolKey: schoolKeyOf(row),
      stage: DeskStage.parse(row.stage),
      waitingSince: row.waitingSince.toISOString(),
      documentCount: row.documentCount,
      pastCycle: row.pastCycle,
    })),
    total,
    carried,
    screening,
    page: input.page,
    pageSize: DOCUMENT_QUEUE_PAGE_SIZE,
  };
}

export async function openApplicationDocuments(
  db: Database,
  files: Files,
  staff: StaffContext,
  applicationId: string,
  meta: RequestMeta,
): Promise<ApplicationToReview> {
  const found = await db.transaction(async (tx) => {
    const application = await findApplicationForStaff(tx, applicationId, staff.schoolKeys);
    if (!application) throw new NotFoundError("No such application.");
    // Refuse before the view is recorded, or a staff member is credited with
    // reading documents the page never showed them.
    const stage = await deskStage(tx, application);
    const round = roundOf(application.stage);
    const [requirements, uploads] = await Promise.all([
      listRequirements(tx, application.id, round),
      listUploads(tx, application.id, round),
    ]);
    await appendAuditLog(tx, {
      actorType: "STAFF",
      actorId: staff.id,
      action: "file.viewed",
      entityType: "application",
      entityId: application.id,
      metadata: { documents: uploads.length },
      ...meta,
    });
    return { application, stage, requirements, uploads };
  });

  const { application, stage, requirements, uploads } = found;
  const grouped = byType(uploads);
  const documents: DocumentToReview[] = [];
  for (const { type, required } of requirements) {
    const list = grouped.get(type) ?? [];
    const newest = list.at(-1);
    if (!newest) continue;
    documents.push({
      documentId: newest.id,
      type,
      required,
      file: DocumentFile.parse(newest),
      url: await files.signDownload(newest),
      sentAt: newest.sentAt.toISOString(),
      attempt: list.length,
      previous: earlier(list),
      decision: newest.decision,
      reason: newest.reason,
    });
  }

  return {
    applicationId: application.id,
    childName: application.childName,
    guardianName: application.guardianName,
    registrationNumber: application.registrationNumber,
    schoolKey: schoolKeyOf(application),
    stage,
    interviewMode: application.interviewMode,
    documents,
    urlExpiresInSeconds: files.downloadUrlSeconds,
    canDecide: staff.role !== "PRINCIPAL",
  };
}

const UNSENT_REASON = "Sekolah baru meminta dokumen ini. Kirimkan juga.";

/**
 * Required registrasi ulang types with no upload. Registration's list is copied
 * when the family applies, but registrasi ulang's may be set late and grow
 * after the family sent, so a check can find one the family never could send.
 */
async function unsentRequired(
  db: Database | Transaction,
  applicationId: string,
  round: DocumentStage,
): Promise<DocumentType[]> {
  if (round === "REGISTRATION") return [];
  const [requirements, uploads] = await Promise.all([
    listRequirements(db, applicationId, round),
    listUploads(db, applicationId, round),
  ]);
  const sent = new Set(uploads.map((upload) => upload.type));
  return requirements
    .filter((requirement) => requirement.required && !sent.has(requirement.type))
    .map((requirement) => requirement.type);
}

/**
 * The whole sitting in one call. Any fix sends the application back together,
 * so a family is asked once rather than after each document, and all-verified
 * moves it to screening. A required document never sent counts as a fix, so
 * the part cannot be done without it and the family gets to send it.
 */
export async function sendDocumentResult(
  db: Database,
  staff: StaffContext,
  input: SendDocumentResultInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  const application = await findApplicationForStaff(db, input.applicationId, staff.schoolKeys);
  if (!application) throw new NotFoundError("No such application.");

  const round = roundOf(application.stage);
  const unsent = await unsentRequired(db, application.id, round);
  const command =
    unsent.length > 0 || input.marks.some((mark) => mark.decision === "NEEDS_FIX")
      ? COMMANDS[round].fix
      : COMMANDS[round].verify;

  await asAlreadyHandled(async () => {
    await runCommand(
      db,
      {
        applicationId: application.id,
        actor: { type: "STAFF", staff },
        expectedSeq: null,
        idempotencyKey: input.idempotencyKey,
        meta,
      },
      command,
      outbox,
      {
        isRetry: async (event) => event.command === command,
        write: async (tx) => {
          const ids = input.marks.map((mark) => mark.documentId);
          const locked = await lockDocumentsForReview(tx, application.id, ids);
          if (locked.length !== ids.length) {
            throw new NotFoundError("One of these documents is not on this application.");
          }
          if (locked.some((row) => row.decided)) {
            throw new AlreadyHandledError("One of these documents was already decided.");
          }
          // Only the newest upload of a type is reviewable. Marking an older
          // one would decide a file the family has already replaced.
          const uploads = await listUploads(tx, application.id, round);
          const newest = [...byType(uploads).values()].map((list) => list.at(-1)!);
          const marked = new Set(ids);
          if (ids.some((id) => !newest.some((upload) => upload.id === id))) {
            throw new AlreadyHandledError("A newer upload replaced one of these documents.");
          }
          // Every waiting document is decided in one sitting, so the server
          // never holds an application half reviewed.
          if (newest.some((upload) => upload.decision === null && !marked.has(upload.id))) {
            throw new AlreadyHandledError(
              "Some documents on this application were left undecided.",
            );
          }
          if (
            command === COMMANDS[round].verify &&
            (await unsentRequired(tx, application.id, round)).length > 0
          ) {
            throw new ConflictError("The school asked for another document just now.");
          }
          for (const mark of input.marks) {
            await insertDocumentReview(tx, {
              documentId: mark.documentId,
              decision: mark.decision,
              reason: mark.decision === "NEEDS_FIX" ? (mark.reason ?? null) : null,
              reviewedByStaffId: staff.id,
            });
          }
          const typeOf = new Map(newest.map((upload) => [upload.id, upload.type]));
          return command === COMMANDS[round].fix
            ? COMMAND_PAYLOADS[command].parse({
                payloadVersion: 1,
                reason: fixReason(input.marks, typeOf, unsent),
              })
            : COMMAND_PAYLOADS[command].parse({ payloadVersion: 1 });
        },
      },
    );
  });
}

/**
 * The email and the history carry one note, so each document that goes back is
 * named above its own reason. Several 2000-character reasons can outgrow the
 * 2000 the command payload takes, so the note is cut to fit rather than
 * refused: the family reads each reason in full on its own document anyway.
 */
function fixReason(
  marks: readonly { documentId: string; decision: string; reason?: string | undefined }[],
  typeOf: ReadonlyMap<string, DocumentType>,
  unsent: readonly DocumentType[],
) {
  const note = [
    ...marks
      .filter((mark) => mark.decision === "NEEDS_FIX" && mark.reason?.trim())
      .map((mark) => {
        const type = typeOf.get(mark.documentId);
        const label = type ? DOCUMENT_LABELS[type] : "Dokumen";
        return `${label}: ${mark.reason!.trim()}`;
      }),
    ...unsent.map((type) => `${DOCUMENT_LABELS[type]}: ${UNSENT_REASON}`),
  ].join("\n\n");
  return note.length <= REASON_MAX ? note : `${note.slice(0, REASON_MAX - 1).trimEnd()}…`;
}

export async function screenApplication(
  db: Database,
  staff: StaffContext,
  input: ScreenApplicationInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  const application = await findApplicationForStaff(db, input.applicationId, staff.schoolKeys);
  if (!application) throw new NotFoundError("No such application.");

  const command = input.decision === "ADVANCE" ? "ADVANCE_TO_INTERVIEW" : "STOP_AT_SCREENING";
  const payload =
    command === "STOP_AT_SCREENING"
      ? COMMAND_PAYLOADS.STOP_AT_SCREENING.parse({ payloadVersion: 1, reason: input.reason })
      : COMMAND_PAYLOADS.ADVANCE_TO_INTERVIEW.parse({ payloadVersion: 1 });

  await asAlreadyHandled(async () => {
    await runCommand(
      db,
      {
        applicationId: application.id,
        actor: { type: "STAFF", staff },
        expectedSeq: null,
        idempotencyKey: input.idempotencyKey,
        meta,
      },
      command,
      outbox,
      { isRetry: async (event) => event.command === command, write: async () => payload },
    );
  });
}

export function documentProblem(file: { contentType: string; byteSize: number }) {
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(file.contentType)) {
    return "TYPE" as const;
  }
  if (file.byteSize <= 0 || file.byteSize > DOCUMENT_MAX_BYTES) return "SIZE" as const;
  return null;
}

/** A stage that moved under the desk reads as someone else having handled it. */
async function asAlreadyHandled(run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof IllegalTransitionError) {
      throw new AlreadyHandledError("This application was already handled.");
    }
    throw error;
  }
}

async function mine(db: Database, applicationId: string, userId: string) {
  const found = await loadApplicationForFamily(db, applicationId, userId);
  if (!found) throw new NotFoundError("No such application.");
  return found;
}

/** Registrasi ulang documents are on the desk only while they wait for a check. */
async function deskStage(
  db: Database | Transaction,
  application: { id: string; stage: ApplicationStage },
): Promise<DeskStage> {
  const { stage } = application;
  if (stage === "DOCUMENTS_REVIEW" || stage === "SCREENING") return stage;
  if (
    stage === "REREGISTRATION" &&
    (await loadPartStates(db, application.id)).DOCUMENTS === "SENT"
  ) {
    return stage;
  }
  throw new AlreadyHandledError("This application is not waiting for the committee.");
}

function schoolKeyOf({ schoolKey }: { schoolKey: string }) {
  if (!isSchoolKey(schoolKey)) throw new Error(`Unknown school ${schoolKey}.`);
  return schoolKey;
}
