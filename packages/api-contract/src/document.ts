import { DOCUMENT_CONTENT_TYPES, DOCUMENT_DECISIONS } from "@mbs/school-config";
import { z } from "zod";

import { COMMAND_PAYLOADS, FamilyStage, InterviewMode } from "./application.ts";
import { DocumentStage, DocumentType, SchoolKey } from "./schemas.ts";

const At = z.iso.datetime();

export const DocumentDecision = z.enum(DOCUMENT_DECISIONS);
export type DocumentDecision = z.infer<typeof DocumentDecision>;

export const DocumentFile = z.object({
  contentType: z.enum(DOCUMENT_CONTENT_TYPES),
  byteSize: z.int().positive(),
});
export type DocumentFile = z.infer<typeof DocumentFile>;

/** What the family did with the earlier upload of the same document, if any. */
export const EarlierUpload = z.object({
  /** 1 for the first upload of this type. */
  attempt: z.int().min(1),
  /** When the committee asked for the fix, not when the file was sent. */
  requestedAt: At,
  /** Why the committee sent it back. */
  reason: z.string(),
});
export type EarlierUpload = z.infer<typeof EarlierUpload>;

/**
 * One required or optional document, as the family sees it. `state` is derived
 * from the newest upload and its review, never stored.
 */
export const FamilyDocument = z.object({
  type: DocumentType,
  required: z.boolean(),
  state: z.enum(["MISSING", "SAVED", "SENT", "NEEDS_FIX", "VERIFIED"]),
  file: DocumentFile.nullable(),
  /** Signed and short-lived, so the family can see its own upload. */
  url: z.url().nullable(),
  sentAt: At.nullable(),
  /** The committee's words, only while this document needs a fix. */
  reason: z.string().nullable(),
  /**
   * The committee sent this one back and has not seen it again. It stays true
   * after the family re-uploads, so the page knows it is still a fix round.
   */
  reopened: z.boolean(),
  /** 0 before the first upload. */
  attempt: z.int().nonnegative(),
  previous: EarlierUpload.nullable(),
});
export type FamilyDocument = z.infer<typeof FamilyDocument>;

export const DocumentsPage = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  stage: FamilyStage,
  /** Registration's documents, or registrasi ulang's once the child is accepted. */
  round: DocumentStage,
  /** Whether the family may upload and send now. */
  canSend: z.boolean(),
  /** Asked for only with the registration documents. */
  interviewMode: InterviewMode.nullable(),
  /** In the order the cycle asks for them, required first. */
  documents: z.array(FamilyDocument),
});
export type DocumentsPage = z.infer<typeof DocumentsPage>;

export const BeginDocumentUploadInput = z.object({
  applicationId: z.uuid(),
  type: DocumentType,
  contentType: z.enum(DOCUMENT_CONTENT_TYPES),
  sha256: z.base64(),
  byteSize: z.int().positive(),
});
export type BeginDocumentUploadInput = z.infer<typeof BeginDocumentUploadInput>;

export const SaveDocumentInput = z.object({
  applicationId: z.uuid(),
  type: DocumentType,
  /**
   * From `beginUpload`, and the key that makes this idempotent: it names one
   * object, so a retry after a cut network saves one upload.
   */
  token: z.string(),
});
export type SaveDocumentInput = z.infer<typeof SaveDocumentInput>;

export const ChooseInterviewModeInput = z.object({
  applicationId: z.uuid(),
  mode: InterviewMode,
  idempotencyKey: z.uuid(),
});
export type ChooseInterviewModeInput = z.infer<typeof ChooseInterviewModeInput>;

export const SubmitDocumentsInput = z.object({
  applicationId: z.uuid(),
  idempotencyKey: z.uuid(),
});
export type SubmitDocumentsInput = z.infer<typeof SubmitDocumentsInput>;

/** Why a submit was refused, so the screen can name the gap rather than guess. */
export const DocumentsIncomplete = z.object({
  missing: z.array(DocumentType),
  modeMissing: z.boolean(),
});
export type DocumentsIncomplete = z.infer<typeof DocumentsIncomplete>;

export const DOCUMENT_QUEUE_PAGE_SIZE = 50;

export const ListWaitingDocumentsInput = z.object({ page: z.int().min(1) });
export type ListWaitingDocumentsInput = z.infer<typeof ListWaitingDocumentsInput>;

/**
 * The desk holds both jobs, so a row says which one it is waiting for.
 * REREGISTRATION is a check of registrasi ulang documents.
 */
export const DeskStage = z.enum(["DOCUMENTS_REVIEW", "SCREENING", "REREGISTRATION"]);
export type DeskStage = z.infer<typeof DeskStage>;

export const WaitingApplication = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  stage: DeskStage,
  /** When it reached that stage, or when registrasi ulang documents were sent. The queue runs oldest first. */
  waitingSince: At,
  documentCount: z.int().nonnegative(),
  pastCycle: z.string().nullable(),
});
export type WaitingApplication = z.infer<typeof WaitingApplication>;

export const WaitingApplicationPage = z.object({
  rows: z.array(WaitingApplication),
  total: z.int().nonnegative(),
  /** How many of `total` came from an earlier cycle. */
  carried: z.int().nonnegative(),
  /** How many of `total` are waiting to be screened rather than checked. */
  screening: z.int().nonnegative(),
  page: z.int().min(1),
  pageSize: z.literal(DOCUMENT_QUEUE_PAGE_SIZE),
});
export type WaitingApplicationPage = z.infer<typeof WaitingApplicationPage>;

export const DocumentToReview = z.object({
  /** The upload's own id. The desk marks a file, never a type. */
  documentId: z.uuid(),
  type: DocumentType,
  required: z.boolean(),
  file: DocumentFile,
  url: z.url(),
  sentAt: At,
  attempt: z.int().min(1),
  previous: EarlierUpload.nullable(),
  /** Set once this upload has been decided, which a re-review leaves alone. */
  decision: DocumentDecision.nullable(),
  reason: z.string().nullable(),
});
export type DocumentToReview = z.infer<typeof DocumentToReview>;

export const ApplicationToReview = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  guardianName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  stage: DeskStage,
  interviewMode: InterviewMode.nullable(),
  documents: z.array(DocumentToReview),
  /** How long every `url` lasts, so the desk asks again before they die. */
  urlExpiresInSeconds: z.int().positive(),
  /** False for a principal, who reads and decides nothing. */
  canDecide: z.boolean(),
});
export type ApplicationToReview = z.infer<typeof ApplicationToReview>;

const Reason = COMMAND_PAYLOADS.REQUEST_DOCUMENT_FIX.shape.reason;

export const DocumentMark = z
  .object({
    documentId: z.uuid(),
    decision: DocumentDecision,
    reason: Reason.optional(),
  })
  .refine((mark) => (mark.decision === "NEEDS_FIX") === (mark.reason !== undefined), {
    message: "A fix needs a reason, and a verified document takes none.",
    path: ["reason"],
  });
export type DocumentMark = z.infer<typeof DocumentMark>;

/**
 * One call for the whole sitting. Every undecided document is marked together,
 * so the server never holds a half-reviewed application.
 */
export const SendDocumentResultInput = z.object({
  applicationId: z.uuid(),
  marks: z.array(DocumentMark).min(1),
  idempotencyKey: z.uuid(),
});
export type SendDocumentResultInput = z.infer<typeof SendDocumentResultInput>;

export const ScreenApplicationInput = z
  .object({
    applicationId: z.uuid(),
    decision: z.enum(["ADVANCE", "STOP"]),
    reason: Reason.optional(),
    idempotencyKey: z.uuid(),
  })
  .refine((input) => (input.decision === "STOP") === (input.reason !== undefined), {
    message: "A stop needs a reason, and advancing takes none.",
    path: ["reason"],
  });
export type ScreenApplicationInput = z.infer<typeof ScreenApplicationInput>;
