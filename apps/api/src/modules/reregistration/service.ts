import {
  COMMAND_PAYLOADS,
  partsMissing,
  type AcceptAgreementInput,
  type AgreementPage,
  type ApplicantProfile,
  type EnrolledExport,
  type EnrollInput,
  type EnrollResult,
  type ExportEnrolledInput,
  type ReregistrationBoard,
  type ReregistrationCounts,
  type SchoolKey,
} from "@mbs/api-contract";
import type { Database } from "@mbs/db";
import { isSchoolKey, SCHOOL_KEYS, SCHOOLS } from "@mbs/school-config";
import { TIME_ZONE } from "@mbs/school-config/format";

import {
  AgreementChangedError,
  AlreadyHandledError,
  ForbiddenError,
  IllegalTransitionError,
  NotFoundError,
} from "../../errors.ts";
import { runCommand, type RequestMeta } from "../application/service.ts";
import { appendAuditLog } from "../audit.ts";
import type { StaffContext } from "../auth/authorization.ts";
import type { OutboxSettings } from "../notification/outbox.ts";
import { SHOWN_AT } from "./family.ts";
import { listPartStates } from "./parts.ts";
import {
  findAcceptance,
  findNewestAgreement,
  insertAcceptance,
  listBoardRows,
  listEnrolled,
  loadForFamily,
} from "./repository.ts";

/** A family whose child was not accepted is told there is no such page, as for any other. */
async function accepted(db: Database, applicationId: string, userId: string) {
  const application = await loadForFamily(db, applicationId, userId);
  if (!application || !SHOWN_AT.has(application.stage)) {
    throw new NotFoundError("No such application.");
  }
  return application;
}

export async function loadAgreementPage(
  db: Database,
  family: { userId: string },
  applicationId: string,
): Promise<AgreementPage> {
  const application = await accepted(db, applicationId, family.userId);
  const [agreement, acceptance] = await Promise.all([
    findNewestAgreement(db, application.schoolId),
    findAcceptance(db, application.id),
  ]);
  return {
    applicationId: application.id,
    childName: application.childName,
    schoolKey: schoolKeyOf(application),
    agreement: agreement && {
      id: agreement.id,
      version: agreement.version,
      body: agreement.body,
      savedAt: agreement.savedAt.toISOString(),
    },
    accepted: acceptance && {
      version: acceptance.version,
      body: acceptance.body,
      typedName: acceptance.typedName,
      at: acceptance.at.toISOString(),
    },
  };
}

export async function acceptAgreement(
  db: Database,
  family: { userId: string },
  input: AcceptAgreementInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
) {
  await accepted(db, input.applicationId, family.userId);
  await asAlreadyHandled(() =>
    runCommand(
      db,
      {
        applicationId: input.applicationId,
        actor: { type: "FAMILY", userId: family.userId },
        expectedSeq: null,
        idempotencyKey: input.idempotencyKey,
        meta,
      },
      "ACCEPT_AGREEMENT",
      outbox,
      {
        isRetry: async (earlier) => earlier.command === "ACCEPT_AGREEMENT",
        write: async (tx, application) => {
          // Read under the application's lock, and a version is never edited,
          // so the one checked here is the one the row points at.
          const newest = await findNewestAgreement(tx, application.schoolId);
          if (newest?.id !== input.agreementVersionId) {
            throw new AgreementChangedError("The agreement changed since it was loaded.");
          }
          const acceptance = await insertAcceptance(tx, {
            applicationId: application.id,
            agreementVersionId: newest.id,
            typedName: input.typedName,
            userId: family.userId,
            ipAddress: meta.ipAddress ?? null,
            userAgent: meta.userAgent ?? null,
          });
          return COMMAND_PAYLOADS.ACCEPT_AGREEMENT.parse({
            payloadVersion: 1,
            acceptanceId: acceptance.id,
            version: newest.version,
          });
        },
      },
    ),
  );
}

export async function loadBoard(db: Database, staff: StaffContext): Promise<ReregistrationBoard> {
  const rows = await listBoardRows(db, staff.schoolKeys);
  const parts = await listPartStates(
    db,
    rows.map((row) => row.applicationId),
  );

  const board = rows.map((row) => ({
    applicationId: row.applicationId,
    childName: row.childName,
    guardianName: row.guardianName,
    registrationNumber: row.registrationNumber,
    schoolKey: schoolKeyOf(row),
    pastCycle: row.pastCycle,
    parts: parts.get(row.applicationId)!,
    waitingPaymentId: row.waitingPaymentId,
    documents: row.documents,
    accepted: row.accepted && {
      ...row.accepted,
      at: new Date(row.accepted.at).toISOString(),
    },
    enrolledAt: row.enrolledAt?.toISOString() ?? null,
  }));

  const schools: ReregistrationCounts[] = SCHOOL_KEYS.filter((key) =>
    staff.schoolKeys.includes(key),
  ).map((schoolKey) => {
    const own = board.filter((row) => row.schoolKey === schoolKey);
    return {
      schoolKey,
      accepted: own.length,
      enrolled: own.filter((row) => row.enrolledAt !== null).length,
      ready: own.filter((row) => row.enrolledAt === null && partsMissing(row.parts).length === 0)
        .length,
    };
  });

  return { schools, rows: board, canEnroll: staff.role !== "PRINCIPAL" };
}

/**
 * Each child is its own transaction, so one whose parts changed since the
 * board loaded is named back and the others still go through.
 */
export async function enroll(
  db: Database,
  staff: StaffContext,
  input: EnrollInput,
  meta: RequestMeta,
  outbox: OutboxSettings,
): Promise<EnrollResult> {
  if (staff.role === "PRINCIPAL") throw new ForbiddenError("Not allowed.");
  const enrolled: string[] = [];
  const refused: string[] = [];
  for (const applicationId of new Set(input.applicationIds)) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop
      await runCommand(
        db,
        {
          applicationId,
          actor: { type: "STAFF", staff },
          expectedSeq: null,
          idempotencyKey: `${input.idempotencyKey}:${applicationId}`,
          meta,
        },
        "CONFIRM_ENROLLMENT",
        outbox,
        {
          isRetry: async (earlier) => earlier.command === "CONFIRM_ENROLLMENT",
          write: async () => COMMAND_PAYLOADS.CONFIRM_ENROLLMENT.parse({ payloadVersion: 1 }),
        },
      );
      enrolled.push(applicationId);
    } catch (error) {
      if (!(error instanceof IllegalTransitionError || error instanceof NotFoundError)) throw error;
      refused.push(applicationId);
    }
  }
  return { enrolled, refused };
}

const COLUMNS = [
  "Nomor pendaftaran",
  "Nama anak",
  "NIK",
  "Tanggal lahir",
  "Jenis kelamin",
  "Asal sekolah",
  "Nama orang tua/wali",
  "Hubungan",
  "Nomor HP",
  "Resmi jadi siswa",
];

const SEX = { MALE: "Laki-laki", FEMALE: "Perempuan" } as const;
const RELATION = { FATHER: "Ayah", MOTHER: "Ibu", GUARDIAN: "Wali" } as const;

export async function exportEnrolled(
  db: Database,
  staff: StaffContext,
  input: ExportEnrolledInput,
  meta: RequestMeta,
): Promise<EnrolledExport> {
  if (!staff.schoolKeys.includes(input.schoolKey)) throw new NotFoundError("No such school.");
  const rows = await listEnrolled(db, input.schoolKey);
  await appendAuditLog(db, {
    actorType: "STAFF",
    actorId: staff.id,
    action: "enrolled.exported",
    entityType: "school",
    entityId: input.schoolKey,
    metadata: { filter: { schoolKey: input.schoolKey, stage: "ENROLLED" }, rows: rows.length },
    ...meta,
  });

  const lines = [
    COLUMNS,
    ...rows.map(({ registrationNumber, profile, enrolledAt }) =>
      studentLine(registrationNumber, profile, enrolledAt),
    ),
  ];
  const school = SCHOOLS.find((one) => one.key === input.schoolKey)!;
  return {
    fileName: `siswa-${school.subdomain}-${samarindaDate(new Date())}.csv`,
    csv: `﻿${lines.map((line) => line.map(cell).join(",")).join("\r\n")}\r\n`,
    rows: rows.length,
  };
}

function studentLine(registrationNumber: string, profile: ApplicantProfile, enrolledAt: Date) {
  return [
    registrationNumber,
    profile.childFullName,
    groupDigits(profile.nik),
    profile.birthDate,
    SEX[profile.sex],
    profile.schoolOfOrigin,
    profile.guardianName,
    RELATION[profile.guardianRelation],
    localPhone(profile.guardianPhone),
    samarindaDate(enrolledAt),
  ];
}

/**
 * Spaced in fours, so a spreadsheet keeps all 16 digits as text instead of
 * rounding them to a number.
 */
function groupDigits(digits: string) {
  return digits.replaceAll(/(\d{4})(?=\d)/g, "$1 ");
}

/** The local form, because a leading + would make a spreadsheet read a number or a formula. */
function localPhone(e164: string) {
  const local = e164.startsWith("+62") ? `0${e164.slice(3)}` : e164;
  return groupDigits(local);
}

function samarindaDate(at: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(at);
}

/**
 * Quoted when it needs to be. A cell a family typed that starts like a formula
 * gets a leading apostrophe, so a spreadsheet shows it rather than runs it.
 */
function cell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A part that moved under the family reads as someone else having handled it. */
async function asAlreadyHandled(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof IllegalTransitionError) {
      throw new AlreadyHandledError("This part was already handled.");
    }
    throw error;
  }
}

function schoolKeyOf({ schoolKey }: { schoolKey: string }): SchoolKey {
  if (!isSchoolKey(schoolKey)) throw new Error(`Unknown school ${schoolKey}.`);
  return schoolKey;
}
