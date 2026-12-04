import type { ApplicationStage, FamilyReregistration } from "@mbs/api-contract";
import type { Database } from "@mbs/db";

import { loadPartStates } from "./parts.ts";
import { findAcceptance, findNewestAgreement, loadForFamily } from "./repository.ts";

/** Registrasi ulang belongs to an accepted child, and stays readable once enrolled. */
export const SHOWN_AT: ReadonlySet<ApplicationStage> = new Set(["REREGISTRATION", "ENROLLED"]);

export async function loadFamilyReregistration(
  db: Database,
  family: { userId: string },
  applicationId: string,
): Promise<FamilyReregistration | null> {
  const application = await loadForFamily(db, applicationId, family.userId);
  if (!application || !SHOWN_AT.has(application.stage)) return null;
  const [parts, agreement, accepted] = await Promise.all([
    loadPartStates(db, application.id),
    findNewestAgreement(db, application.schoolId),
    findAcceptance(db, application.id),
  ]);
  return {
    parts,
    fee: application.fee,
    proofSentAt: application.proofSentAt?.toISOString() ?? null,
    documentsRequired: application.documentsRequired,
    agreement: agreement && {
      id: agreement.id,
      version: agreement.version,
      savedAt: agreement.savedAt.toISOString(),
    },
    accepted: accepted && {
      version: accepted.version,
      typedName: accepted.typedName,
      at: accepted.at.toISOString(),
    },
  };
}
