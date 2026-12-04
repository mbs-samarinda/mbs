import type {
  ActorType,
  ApplicationCommand,
  ApplicationStage,
  CommandPayload,
  FamilyStage,
  PartState,
  PartStates,
  ReregistrationPart,
} from "@mbs/api-contract";
import { APPLICATION_COMMANDS, END_STAGES } from "@mbs/school-config";

type Transition = Effects &
  (
    | { from: "NONE"; to: ApplicationStage; whenFree: ApplicationStage }
    | { from: readonly ApplicationStage[] | "ANY_OPEN"; to: ApplicationStage | "SAME" }
  );

type Effects = {
  actors: readonly ActorType[];
  familyVisible: boolean;
  notification: string | null;
  requiresNewest?: Requirement;
  /** A registrasi ulang step: legal only from these states of its part, and it leaves the part in `to`. */
  part?: { name: ReregistrationPart; from: readonly PartState[]; to: PartState };
  /** Legal only once every registrasi ulang part is done. */
  requiresEveryPart?: true;
};

type Requirement = {
  [C in ApplicationCommand]: { command: C; payload: Partial<CommandPayload<C>> };
}[ApplicationCommand];

const FAMILY = ["FAMILY"] as const;
const STAFF = ["STAFF"] as const;
const SYSTEM = ["SYSTEM"] as const;

export const TRANSITIONS = {
  SUBMIT: {
    from: "NONE",
    to: "PAYMENT_DUE",
    whenFree: "DOCUMENTS_DUE",
    actors: FAMILY,
    familyVisible: true,
    notification: "application-submitted",
  },
  UPLOAD_PAYMENT_PROOF: {
    from: ["PAYMENT_DUE"],
    to: "PAYMENT_REVIEW",
    actors: FAMILY,
    familyVisible: true,
    notification: "payment-received",
  },
  APPROVE_PAYMENT: {
    from: ["PAYMENT_REVIEW"],
    to: "DOCUMENTS_DUE",
    actors: STAFF,
    familyVisible: true,
    notification: "payment-approved",
  },
  REJECT_PAYMENT: {
    from: ["PAYMENT_REVIEW"],
    to: "PAYMENT_DUE",
    actors: STAFF,
    familyVisible: true,
    notification: "payment-rejected",
  },
  SUBMIT_DOCUMENTS: {
    from: ["DOCUMENTS_DUE"],
    to: "DOCUMENTS_REVIEW",
    actors: FAMILY,
    familyVisible: true,
    notification: "documents-received",
  },
  REQUEST_DOCUMENT_FIX: {
    from: ["DOCUMENTS_REVIEW"],
    to: "DOCUMENTS_DUE",
    actors: STAFF,
    familyVisible: true,
    notification: "documents-need-fix",
  },
  VERIFY_DOCUMENTS: {
    from: ["DOCUMENTS_REVIEW"],
    to: "SCREENING",
    actors: STAFF,
    familyVisible: true,
    notification: "documents-verified",
  },
  ADVANCE_TO_INTERVIEW: {
    from: ["SCREENING"],
    to: "INTERVIEW_PENDING",
    actors: STAFF,
    familyVisible: true,
    notification: "advanced-to-interview",
  },
  STOP_AT_SCREENING: {
    from: ["SCREENING"],
    to: "NOT_ADVANCED",
    actors: STAFF,
    familyVisible: true,
    notification: "stopped-at-screening",
  },
  SCHEDULE_INTERVIEW: {
    from: ["INTERVIEW_PENDING"],
    to: "INTERVIEW_SCHEDULED",
    actors: STAFF,
    familyVisible: true,
    notification: "interview-scheduled",
  },
  RESCHEDULE_INTERVIEW: {
    from: ["INTERVIEW_SCHEDULED"],
    to: "SAME",
    actors: STAFF,
    familyVisible: true,
    notification: "interview-rescheduled",
  },
  RECORD_ATTENDED: {
    from: ["INTERVIEW_SCHEDULED"],
    to: "INTERVIEWED",
    actors: STAFF,
    familyVisible: true,
    notification: "interview-attended",
  },
  RECORD_NO_SHOW: {
    from: ["INTERVIEW_SCHEDULED"],
    to: "INTERVIEW_PENDING",
    actors: STAFF,
    familyVisible: true,
    notification: "interview-missed",
  },
  DECIDE: {
    from: ["INTERVIEWED", "DECIDED"],
    to: "DECIDED",
    actors: STAFF,
    familyVisible: false,
    notification: null,
  },
  PUBLISH_ACCEPTED: {
    from: ["DECIDED"],
    to: "REREGISTRATION",
    actors: SYSTEM,
    familyVisible: true,
    notification: "result-accepted",
    requiresNewest: { command: "DECIDE", payload: { decision: "ACCEPTED" } },
  },
  PUBLISH_NOT_ACCEPTED: {
    from: ["DECIDED"],
    to: "NOT_ACCEPTED",
    actors: SYSTEM,
    familyVisible: true,
    notification: "result-not-accepted",
    requiresNewest: { command: "DECIDE", payload: { decision: "NOT_ACCEPTED" } },
  },
  // Registrasi ulang stays one stage. Each part is checked as it arrives, so
  // its steps keep the stage and move only their own part.
  UPLOAD_REREGISTRATION_PROOF: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: FAMILY,
    familyVisible: true,
    notification: "reregistration-payment-received",
    part: { name: "PAYMENT", from: ["DUE", "RETURNED"], to: "SENT" },
  },
  APPROVE_REREGISTRATION_PAYMENT: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: STAFF,
    familyVisible: true,
    notification: "reregistration-payment-approved",
    part: { name: "PAYMENT", from: ["SENT"], to: "DONE" },
  },
  REJECT_REREGISTRATION_PAYMENT: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: STAFF,
    familyVisible: true,
    notification: "reregistration-payment-rejected",
    part: { name: "PAYMENT", from: ["SENT"], to: "RETURNED" },
  },
  SUBMIT_REREGISTRATION: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: FAMILY,
    familyVisible: true,
    notification: "reregistration-received",
    part: { name: "DOCUMENTS", from: ["DUE", "RETURNED"], to: "SENT" },
  },
  REQUEST_REREGISTRATION_FIX: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: STAFF,
    familyVisible: true,
    notification: "reregistration-needs-fix",
    part: { name: "DOCUMENTS", from: ["SENT"], to: "RETURNED" },
  },
  VERIFY_REREGISTRATION_DOCUMENTS: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: STAFF,
    familyVisible: true,
    notification: "reregistration-documents-verified",
    part: { name: "DOCUMENTS", from: ["SENT"], to: "DONE" },
  },
  // Typing the name is the agreement. Nobody checks it after.
  ACCEPT_AGREEMENT: {
    from: ["REREGISTRATION"],
    to: "SAME",
    actors: FAMILY,
    familyVisible: true,
    notification: "agreement-accepted",
    part: { name: "AGREEMENT", from: ["DUE"], to: "DONE" },
  },
  CONFIRM_ENROLLMENT: {
    from: ["REREGISTRATION"],
    to: "ENROLLED",
    actors: STAFF,
    familyVisible: true,
    notification: "enrolled",
    requiresEveryPart: true,
  },
  WITHDRAW: {
    from: "ANY_OPEN",
    to: "WITHDRAWN",
    actors: ["FAMILY", "STAFF"],
    familyVisible: true,
    notification: "withdrawn",
  },
  ADD_NOTE: {
    from: "ANY_OPEN",
    to: "SAME",
    actors: STAFF,
    familyVisible: false,
    notification: null,
  },
  CHANGE_INTERVIEW_MODE: {
    from: ["DOCUMENTS_DUE", "DOCUMENTS_REVIEW", "SCREENING", "INTERVIEW_PENDING"],
    to: "SAME",
    actors: ["FAMILY", "STAFF"],
    familyVisible: true,
    notification: null,
  },
  EDIT_PROFILE: {
    from: "ANY_OPEN",
    to: "SAME",
    actors: ["FAMILY", "STAFF"],
    familyVisible: true,
    notification: null,
  },
} as const satisfies Record<ApplicationCommand, Transition>;

/**
 * The stages where the committee acts next: a staff-only command names the stage
 * and moves the application somewhere else. DECIDED drops out on its own, because
 * DECIDE keeps it DECIDED and the system publishes it.
 *
 * INTERVIEW_SCHEDULED is taken out by hand. It is the committee's turn only once
 * the interview time has passed, and the Wawancara desk shows those times
 * itself, with any that passed unrecorded on its Hari ini tab.
 *
 * REREGISTRATION is taken out too. Whose turn it is depends on its parts, not
 * the stage, and each check already counts on its own desk: Pembayaran,
 * Dokumen, and Daftar ulang for enrolling.
 */
export const COMMITTEE_STAGES: readonly ApplicationStage[] = [
  ...new Set(
    Object.values(TRANSITIONS as Record<ApplicationCommand, Transition>).flatMap((row) =>
      row.actors.length === 1 && row.actors[0] === "STAFF" && Array.isArray(row.from)
        ? row.from.filter((stage) => row.to !== "SAME" && row.to !== stage)
        : [],
    ),
  ),
].filter((stage) => stage !== "INTERVIEW_SCHEDULED" && stage !== "REREGISTRATION");

export function needsCommittee(stage: ApplicationStage) {
  return COMMITTEE_STAGES.includes(stage);
}

export type NotificationKey = NonNullable<(typeof TRANSITIONS)[ApplicationCommand]["notification"]>;

export type TransitionResult =
  | { ok: true; to: ApplicationStage; familyVisible: boolean; notification: NotificationKey | null }
  | {
      ok: false;
      refusal: "ILLEGAL_STAGE" | "ACTOR_NOT_ALLOWED" | "REQUIREMENT_UNMET" | "PART_NOT_READY";
    };

/** A decided application reads as still waiting, so a family learns nothing before publication. */
export function familyStage(stage: ApplicationStage): FamilyStage {
  return stage === "DECIDED" ? "INTERVIEWED" : stage;
}

export function isEndStage(stage: ApplicationStage) {
  return (END_STAGES as readonly ApplicationStage[]).includes(stage);
}

export function requiredCommand(command: ApplicationCommand) {
  const row: Transition = TRANSITIONS[command];
  return row.requiresNewest?.command ?? null;
}

export function readsParts(command: ApplicationCommand) {
  const row: Transition = TRANSITIONS[command];
  return row.part !== undefined || row.requiresEveryPart === true;
}

type Context = {
  newestRequiredPayload?: unknown;
  registrationFee?: number;
  parts?: PartStates | undefined;
};

export function transition(
  stage: ApplicationStage | null,
  command: ApplicationCommand,
  actorType: ActorType,
  context: Context = {},
): TransitionResult {
  const row: Transition = TRANSITIONS[command];

  const to = destination(row, stage, context.registrationFee);
  if (to === null) return { ok: false, refusal: "ILLEGAL_STAGE" };
  if (!row.actors.includes(actorType)) return { ok: false, refusal: "ACTOR_NOT_ALLOWED" };
  if (row.requiresNewest && !carries(context.newestRequiredPayload, row.requiresNewest.payload)) {
    return { ok: false, refusal: "REQUIREMENT_UNMET" };
  }
  if (row.part && !(context.parts && row.part.from.includes(context.parts[row.part.name]))) {
    return { ok: false, refusal: "PART_NOT_READY" };
  }
  if (row.requiresEveryPart && !(context.parts && everyPartDone(context.parts))) {
    return { ok: false, refusal: "PART_NOT_READY" };
  }

  return {
    ok: true,
    to,
    familyVisible: row.familyVisible,
    notification: TRANSITIONS[command].notification,
  };
}

function everyPartDone(parts: PartStates) {
  return Object.values(parts).every((state) => state === "DONE");
}

export const PART_MOVES = APPLICATION_COMMANDS.flatMap((command) => {
  const row: Transition = TRANSITIONS[command];
  return row.part ? [{ command, ...row.part }] : [];
});

export type PartFacts = {
  /** The newest part-moving command of each part, if any. */
  newest: Partial<Record<ReregistrationPart, ApplicationCommand>>;
  /** Null while the school has not set it. */
  fee: number | null;
  /** Registrasi ulang documents the school lists, optional ones included. */
  documentsListed: number;
  /** Required ones. Optional ones alone ask nothing of the family. */
  documentsAsked: number;
  hasAgreement: boolean;
};

/**
 * Each part is the state its newest step left it in. Before any step, a part
 * the school does not ask for is done, and one it has not set up yet waits on
 * the school. An empty document list counts as not set up, not as asking
 * nothing, so a forgotten list holds enrolling back.
 */
export function partStates(facts: PartFacts): PartStates {
  const moved = (part: ReregistrationPart) => {
    const command = facts.newest[part];
    return PART_MOVES.find((move) => move.command === command)?.to;
  };
  return {
    PAYMENT:
      moved("PAYMENT") ?? (facts.fee === null ? "UNAVAILABLE" : facts.fee === 0 ? "DONE" : "DUE"),
    DOCUMENTS:
      moved("DOCUMENTS") ??
      (facts.documentsListed === 0 ? "UNAVAILABLE" : facts.documentsAsked === 0 ? "DONE" : "DUE"),
    AGREEMENT: moved("AGREEMENT") ?? (facts.hasAgreement ? "DUE" : "UNAVAILABLE"),
  };
}

function destination(row: Transition, stage: ApplicationStage | null, registrationFee?: number) {
  if (row.from === "NONE") {
    if (stage !== null) return null;
    return registrationFee === 0 ? row.whenFree : row.to;
  }
  if (stage === null) return null;
  const allowed = row.from === "ANY_OPEN" ? !isEndStage(stage) : row.from.includes(stage);
  if (!allowed) return null;
  return row.to === "SAME" ? stage : row.to;
}

function carries(payload: unknown, fields: object) {
  if (typeof payload !== "object" || payload === null) return false;
  const actual = new Map(Object.entries(payload));
  return Object.entries(fields).every(([key, value]) => actual.get(key) === value);
}
