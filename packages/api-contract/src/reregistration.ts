import { z } from "zod";

import { SchoolKey } from "./schemas.ts";

const At = z.iso.datetime();

export const REREGISTRATION_PARTS = ["PAYMENT", "DOCUMENTS", "AGREEMENT"] as const;
export const ReregistrationPart = z.enum(REREGISTRATION_PARTS);
export type ReregistrationPart = z.infer<typeof ReregistrationPart>;

/**
 * DUE and RETURNED wait on the family, SENT on the committee. UNAVAILABLE waits
 * on the school, which has not set the fee or the agreement yet. DONE is also a
 * part the school does not ask for: a fee of Rp0, or no documents.
 */
export const PartState = z.enum(["DUE", "SENT", "RETURNED", "DONE", "UNAVAILABLE"]);
export type PartState = z.infer<typeof PartState>;

export const PartStates = z.object({
  PAYMENT: PartState,
  DOCUMENTS: PartState,
  AGREEMENT: PartState,
});
export type PartStates = z.infer<typeof PartStates>;

export type ReregistrationTurn = "FAMILY" | "COMMITTEE" | "SCHOOL";

/** Whose move it is. The family's comes first, so a part it can do is never hidden behind a check. */
export function reregistrationTurn(parts: PartStates): ReregistrationTurn {
  const states = Object.values(parts);
  if (states.some((state) => state === "DUE" || state === "RETURNED")) return "FAMILY";
  if (states.includes("UNAVAILABLE")) return "SCHOOL";
  return "COMMITTEE";
}

export function partsMissing(parts: PartStates): ReregistrationPart[] {
  return REREGISTRATION_PARTS.filter((part) => parts[part] !== "DONE");
}

export const AgreementShown = z.object({
  id: z.uuid(),
  version: z.int().min(1),
  savedAt: At,
});
export type AgreementShown = z.infer<typeof AgreementShown>;

export const Acceptance = z.object({
  version: z.int().min(1),
  typedName: z.string(),
  at: At,
});
export type Acceptance = z.infer<typeof Acceptance>;

/** What the status page shows under Daftar ulang. */
export const FamilyReregistration = z.object({
  parts: PartStates,
  /** Null while the school has not set it. */
  fee: z.int().nonnegative().nullable(),
  /** The newest proof's time. */
  proofSentAt: At.nullable(),
  documentsRequired: z.int().nonnegative(),
  /** The newest version, the one the family would agree to. */
  agreement: AgreementShown.nullable(),
  accepted: Acceptance.nullable(),
});
export type FamilyReregistration = z.infer<typeof FamilyReregistration>;

export const AgreementPage = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  schoolKey: SchoolKey,
  /** Null when the school has not written one yet. */
  agreement: AgreementShown.extend({ body: z.string() }).nullable(),
  /** The version this family agreed to, with that version's own text. */
  accepted: Acceptance.extend({ body: z.string() }).nullable(),
});
export type AgreementPage = z.infer<typeof AgreementPage>;

export const TYPED_NAME_MAX = 200;

export const AcceptAgreementInput = z.object({
  applicationId: z.uuid(),
  /** The version on screen. A newer one is refused, so nobody agrees to text they never saw. */
  agreementVersionId: z.uuid(),
  typedName: z
    .string()
    .trim()
    .min(1, "Ketik nama lengkap kamu untuk menyetujui.")
    .max(TYPED_NAME_MAX, `Nama paling panjang ${TYPED_NAME_MAX} huruf.`),
  idempotencyKey: z.uuid(),
});
export type AcceptAgreementInput = z.infer<typeof AcceptAgreementInput>;

export const WithdrawInput = z.object({ applicationId: z.uuid(), idempotencyKey: z.uuid() });
export type WithdrawInput = z.infer<typeof WithdrawInput>;

export const ReregistrationRow = z.object({
  applicationId: z.uuid(),
  childName: z.string(),
  guardianName: z.string(),
  registrationNumber: z.string(),
  schoolKey: SchoolKey,
  /** The cycle it registered in, named only when that is not the current one. */
  pastCycle: z.string().nullable(),
  parts: PartStates,
  /** The proof waiting for a check, so the row can open it on the payment desk. */
  waitingPaymentId: z.uuid().nullable(),
  documents: z.object({
    asked: z.int().nonnegative(),
    verified: z.int().nonnegative(),
    waiting: z.int().nonnegative(),
  }),
  accepted: Acceptance.nullable(),
  enrolledAt: At.nullable(),
});
export type ReregistrationRow = z.infer<typeof ReregistrationRow>;

export const ReregistrationCounts = z.object({
  schoolKey: SchoolKey,
  /** Every accepted child on the board, enrolled ones included. */
  accepted: z.int().nonnegative(),
  enrolled: z.int().nonnegative(),
  /** All three parts done and not enrolled yet. */
  ready: z.int().nonnegative(),
});
export type ReregistrationCounts = z.infer<typeof ReregistrationCounts>;

/** Every school the staff member covers at once: a few hundred rows at most. */
export const ReregistrationBoard = z.object({
  schools: z.array(ReregistrationCounts),
  rows: z.array(ReregistrationRow),
  canEnroll: z.boolean(),
});
export type ReregistrationBoard = z.infer<typeof ReregistrationBoard>;

export const ENROLL_BATCH_MAX = 500;

export const EnrollInput = z.object({
  applicationIds: z.array(z.uuid()).min(1).max(ENROLL_BATCH_MAX),
  /** One per click. Each child's own key is made from it, so a retry enrolls nobody twice. */
  idempotencyKey: z.uuid(),
});
export type EnrollInput = z.infer<typeof EnrollInput>;

export const EnrollResult = z.object({
  enrolled: z.array(z.uuid()),
  /** Children whose parts changed since the board loaded, or who left it. */
  refused: z.array(z.uuid()),
});
export type EnrollResult = z.infer<typeof EnrollResult>;

export const ExportEnrolledInput = z.object({ schoolKey: SchoolKey });
export type ExportEnrolledInput = z.infer<typeof ExportEnrolledInput>;

export const EnrolledExport = z.object({
  fileName: z.string(),
  /** With a byte order mark, so a spreadsheet reads it as UTF-8. */
  csv: z.string(),
  rows: z.int().nonnegative(),
});
export type EnrolledExport = z.infer<typeof EnrolledExport>;
