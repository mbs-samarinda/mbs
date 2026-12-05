import { PAYMENT_DECISIONS, PAYMENT_PURPOSES, PROOF_CONTENT_TYPES } from "@mbs/school-config";
import { z } from "zod";

import { COMMAND_PAYLOADS, FamilyStage } from "./application.ts";
import { SchoolKey } from "./schemas.ts";

const At = z.iso.datetime();

export const PaymentPurpose = z.enum(PAYMENT_PURPOSES);
export type PaymentPurpose = z.infer<typeof PaymentPurpose>;

export const PaymentDecision = z.enum(PAYMENT_DECISIONS);
export type PaymentDecision = z.infer<typeof PaymentDecision>;

export const ProofFile = z.object({
  contentType: z.enum(PROOF_CONTENT_TYPES),
  byteSize: z.int().positive(),
});
export type ProofFile = z.infer<typeof ProofFile>;

export const PaymentAttempt = z.object({
  id: z.uuid(),
  /** What was owed when this proof was sent, which a fee set later does not move. */
  amountDue: z.int().nonnegative(),
  sentAt: At,
  file: ProofFile,
  /** Signed and short-lived, so the family can see what it sent. Its own file. */
  url: z.url(),
  decision: PaymentDecision.nullable(),
  /** Written by the committee for the family to read. Only on a rejection. */
  reason: z.string().nullable(),
});
export type PaymentAttempt = z.infer<typeof PaymentAttempt>;

/**
 * The account as stored, not re-run through the form's rules. A rule that
 * tightens later must never take a family's payment page down.
 */
export const StoredBankAccount = z.object({
  bankName: z.string(),
  accountNumber: z.string(),
  accountHolder: z.string(),
});
export type StoredBankAccount = z.infer<typeof StoredBankAccount>;

export const PaymentPage = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  stage: FamilyStage,
  /** The registration fee, or the registrasi ulang fee once the child is accepted. */
  purpose: PaymentPurpose,
  /**
   * Copied when it became owed, so a later fee change never moves it. Null only
   * for a registrasi ulang fee the school has not set.
   */
  amountDue: z.int().nonnegative().nullable(),
  /** Whether a proof may be sent now. */
  canSend: z.boolean(),
  /** Null while an administrator has not filled the cycle's bank account in. */
  account: StoredBankAccount.nullable(),
  /** This purpose's, newest first. */
  attempts: z.array(PaymentAttempt),
});
export type PaymentPage = z.infer<typeof PaymentPage>;

export const BeginUploadInput = z.object({
  applicationId: z.uuid(),
  contentType: z.enum(PROOF_CONTENT_TYPES),
  byteSize: z.int().positive(),
  /** Base64 SHA-256 of the exact bytes the browser is about to send. */
  sha256: z.base64(),
});
export type BeginUploadInput = z.infer<typeof BeginUploadInput>;

export const SignedUpload = z.object({
  uploadUrl: z.url(),
  token: z.string(),
  expiresInSeconds: z.int().positive(),
});
export type SignedUpload = z.infer<typeof SignedUpload>;

export const SendProofInput = z.object({
  applicationId: z.uuid(),
  token: z.string(),
  /** Made once per chosen file, so a retry after a cut network sends one proof. */
  idempotencyKey: z.uuid(),
});
export type SendProofInput = z.infer<typeof SendProofInput>;

export const PAYMENT_QUEUE_PAGE_SIZE = 50;

export const ListWaitingProofsInput = z.object({ page: z.int().min(1) });
export type ListWaitingProofsInput = z.infer<typeof ListWaitingProofsInput>;

export const WaitingProof = z.object({
  paymentId: z.uuid(),
  purpose: PaymentPurpose,
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  amountDue: z.int().nonnegative(),
  sentAt: At,
  /** 1 for a first proof, higher after a rejection. */
  attempt: z.int().min(1),
  /** The cycle the child registered in, named only when that is not the current one. */
  pastCycle: z.string().nullable(),
});
export type WaitingProof = z.infer<typeof WaitingProof>;

export const WaitingProofPage = z.object({
  rows: z.array(WaitingProof),
  total: z.int().nonnegative(),
  /** How many of `total` came from an earlier cycle. */
  carried: z.int().nonnegative(),
  page: z.int().min(1),
  pageSize: z.literal(PAYMENT_QUEUE_PAGE_SIZE),
});
export type WaitingProofPage = z.infer<typeof WaitingProofPage>;

export const PaymentRef = z.object({ paymentId: z.uuid() });
export type PaymentRef = z.infer<typeof PaymentRef>;

export const ProofToReview = z.object({
  paymentId: z.uuid(),
  purpose: PaymentPurpose,
  applicationId: z.uuid(),
  childName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  guardianName: z.string(),
  amountDue: z.int().nonnegative(),
  sentAt: At,
  attempt: z.int().min(1),
  file: ProofFile,
  url: z.url(),
  /** How long `url` lasts, so the desk asks again before it dies rather than after. */
  urlExpiresInSeconds: z.int().positive(),
  /** Someone has already approved or rejected this attempt. */
  decided: z.boolean(),
  /** False for a principal, who reads and decides nothing. */
  canDecide: z.boolean(),
});
export type ProofToReview = z.infer<typeof ProofToReview>;

export const DecideProofInput = PaymentRef.extend({
  decision: PaymentDecision,
  reason: COMMAND_PAYLOADS.REJECT_PAYMENT.shape.reason.optional(),
  idempotencyKey: z.uuid(),
}).refine((input) => (input.decision === "REJECTED") === (input.reason !== undefined), {
  message: "A rejection needs a reason, and an approval takes none.",
  path: ["reason"],
});
export type DecideProofInput = z.infer<typeof DecideProofInput>;
