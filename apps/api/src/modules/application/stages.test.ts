import type {
  ActorType,
  ApplicationCommand,
  ApplicationStage,
  PartStates,
} from "@mbs/api-contract";
import {
  ACTOR_TYPES,
  APPLICATION_COMMANDS,
  APPLICATION_STAGES,
  END_STAGES,
} from "@mbs/school-config";
import { describe, expect, it } from "vitest";

import {
  COMMITTEE_STAGES,
  PART_MOVES,
  TRANSITIONS,
  familyStage,
  isEndStage,
  partStates,
  transition,
} from "./stages.ts";

const OPEN_STAGES = APPLICATION_STAGES.filter((stage) => !isEndStage(stage));

/**
 * The stage table from knowledge/docs/admission.md, written out by hand rather
 * than read from TRANSITIONS, so the test checks the code against the design
 * and not against itself.
 */
const DESIGN: [ApplicationStage | null, ApplicationCommand, ApplicationStage, ActorType[]][] = [
  [null, "SUBMIT", "PAYMENT_DUE", ["FAMILY"]],
  ["PAYMENT_DUE", "UPLOAD_PAYMENT_PROOF", "PAYMENT_REVIEW", ["FAMILY"]],
  ["PAYMENT_REVIEW", "APPROVE_PAYMENT", "DOCUMENTS_DUE", ["STAFF"]],
  ["PAYMENT_REVIEW", "REJECT_PAYMENT", "PAYMENT_DUE", ["STAFF"]],
  ["DOCUMENTS_DUE", "SUBMIT_DOCUMENTS", "DOCUMENTS_REVIEW", ["FAMILY"]],
  ["DOCUMENTS_REVIEW", "REQUEST_DOCUMENT_FIX", "DOCUMENTS_DUE", ["STAFF"]],
  ["DOCUMENTS_REVIEW", "VERIFY_DOCUMENTS", "SCREENING", ["STAFF"]],
  ["SCREENING", "ADVANCE_TO_INTERVIEW", "INTERVIEW_PENDING", ["STAFF"]],
  ["SCREENING", "STOP_AT_SCREENING", "NOT_ADVANCED", ["STAFF"]],
  ["INTERVIEW_PENDING", "SCHEDULE_INTERVIEW", "INTERVIEW_SCHEDULED", ["STAFF"]],
  ["INTERVIEW_SCHEDULED", "RESCHEDULE_INTERVIEW", "INTERVIEW_SCHEDULED", ["STAFF"]],
  ["INTERVIEW_SCHEDULED", "RECORD_ATTENDED", "INTERVIEWED", ["STAFF"]],
  ["INTERVIEW_SCHEDULED", "RECORD_NO_SHOW", "INTERVIEW_PENDING", ["STAFF"]],
  ["INTERVIEWED", "DECIDE", "DECIDED", ["STAFF"]],
  ["DECIDED", "DECIDE", "DECIDED", ["STAFF"]],
  ["DECIDED", "PUBLISH_ACCEPTED", "REREGISTRATION", ["SYSTEM"]],
  ["DECIDED", "PUBLISH_NOT_ACCEPTED", "NOT_ACCEPTED", ["SYSTEM"]],
  ["REREGISTRATION", "UPLOAD_REREGISTRATION_PROOF", "REREGISTRATION", ["FAMILY"]],
  ["REREGISTRATION", "APPROVE_REREGISTRATION_PAYMENT", "REREGISTRATION", ["STAFF"]],
  ["REREGISTRATION", "REJECT_REREGISTRATION_PAYMENT", "REREGISTRATION", ["STAFF"]],
  ["REREGISTRATION", "SUBMIT_REREGISTRATION", "REREGISTRATION", ["FAMILY"]],
  ["REREGISTRATION", "REQUEST_REREGISTRATION_FIX", "REREGISTRATION", ["STAFF"]],
  ["REREGISTRATION", "VERIFY_REREGISTRATION_DOCUMENTS", "REREGISTRATION", ["STAFF"]],
  ["REREGISTRATION", "ACCEPT_AGREEMENT", "REREGISTRATION", ["FAMILY"]],
  ["REREGISTRATION", "CONFIRM_ENROLLMENT", "ENROLLED", ["STAFF"]],
  ...OPEN_STAGES.map(
    (stage) =>
      [stage, "WITHDRAW", "WITHDRAWN", ["FAMILY", "STAFF"]] satisfies (typeof DESIGN)[number],
  ),
  ...OPEN_STAGES.map(
    (stage) => [stage, "ADD_NOTE", stage, ["STAFF"]] satisfies (typeof DESIGN)[number],
  ),
  ...OPEN_STAGES.map(
    (stage) =>
      [stage, "EDIT_PROFILE", stage, ["FAMILY", "STAFF"]] satisfies (typeof DESIGN)[number],
  ),
  ...(["DOCUMENTS_DUE", "DOCUMENTS_REVIEW", "SCREENING", "INTERVIEW_PENDING"] as const).map(
    (stage) =>
      [
        stage,
        "CHANGE_INTERVIEW_MODE",
        stage,
        ["FAMILY", "STAFF"],
      ] satisfies (typeof DESIGN)[number],
  ),
];

function designRow(stage: ApplicationStage | null, command: ApplicationCommand) {
  return DESIGN.find(([from, rowCommand]) => from === stage && rowCommand === command);
}

const EVERY_STAGE = [null, ...APPLICATION_STAGES];

/** Publishing announces a decision, so it needs the newest DECIDE to agree. */
const PUBLISHES = new Map<ApplicationCommand, "ACCEPTED" | "NOT_ACCEPTED">([
  ["PUBLISH_ACCEPTED", "ACCEPTED"],
  ["PUBLISH_NOT_ACCEPTED", "NOT_ACCEPTED"],
]);

function newestDecision(command: ApplicationCommand) {
  const decision = PUBLISHES.get(command);
  return decision && { payloadVersion: 1, decision };
}

const ALL_DONE: PartStates = { PAYMENT: "DONE", DOCUMENTS: "DONE", AGREEMENT: "DONE" };

/** What a command needs to be legal, so the design rows test the stage and the actor alone. */
function readyFor(command: ApplicationCommand) {
  const move = PART_MOVES.find((row) => row.command === command);
  const parts = move ? { ...ALL_DONE, [move.name]: move.from[0]! } : ALL_DONE;
  return { newestRequiredPayload: newestDecision(command), parts };
}

describe("transition", () => {
  it.each(DESIGN)("%s + %s goes to %s for %j", (from, command, to, actors) => {
    for (const actor of actors) {
      expect(transition(from, command, actor, readyFor(command))).toMatchObject({
        ok: true,
        to,
      });
    }
  });

  it.each([
    ["PUBLISH_ACCEPTED", "NOT_ACCEPTED"],
    ["PUBLISH_NOT_ACCEPTED", "ACCEPTED"],
  ] as const)("refuses %s when the newest decision is %s", (command, decision) => {
    expect(
      transition("DECIDED", command, "SYSTEM", {
        newestRequiredPayload: { payloadVersion: 1, decision },
      }),
    ).toEqual({
      ok: false,
      refusal: "REQUIREMENT_UNMET",
    });
  });

  it("refuses to publish before anything was decided", () => {
    expect(
      transition("DECIDED", "PUBLISH_ACCEPTED", "SYSTEM", { newestRequiredPayload: null }),
    ).toEqual({
      ok: false,
      refusal: "REQUIREMENT_UNMET",
    });
  });

  it("refuses an actor the design does not name", () => {
    for (const [from, command, , actors] of DESIGN) {
      for (const actor of ACTOR_TYPES.filter((type) => !actors.includes(type))) {
        expect(transition(from, command, actor)).toEqual({
          ok: false,
          refusal: "ACTOR_NOT_ALLOWED",
        });
      }
    }
  });

  it("refuses every stage and command pair the design leaves out", () => {
    let refused = 0;
    for (const stage of EVERY_STAGE) {
      for (const command of APPLICATION_COMMANDS) {
        if (designRow(stage, command)) continue;
        for (const actor of ACTOR_TYPES) {
          expect(transition(stage, command, actor)).toEqual({
            ok: false,
            refusal: "ILLEGAL_STAGE",
          });
          refused += 1;
        }
      }
    }
    expect(refused).toBeGreaterThan(500);
  });

  it.each(END_STAGES)("lets nothing move an application out of %s", (stage) => {
    for (const command of APPLICATION_COMMANDS) {
      for (const actor of ACTOR_TYPES) {
        expect(transition(stage, command, actor).ok).toBe(false);
      }
    }
  });

  it("shows a family every stage but a decision, which reads as still waiting", () => {
    expect(APPLICATION_STAGES.filter((stage) => familyStage(stage) !== stage)).toEqual(["DECIDED"]);
    expect(familyStage("DECIDED")).toBe("INTERVIEWED");
  });

  it("keeps the decision from the family until it is published", () => {
    expect(transition("INTERVIEWED", "DECIDE", "STAFF")).toMatchObject({
      familyVisible: false,
      notification: null,
    });
    expect(
      transition("DECIDED", "PUBLISH_ACCEPTED", "SYSTEM", readyFor("PUBLISH_ACCEPTED")),
    ).toMatchObject({
      familyVisible: true,
    });
  });

  it("keeps staff notes from the family", () => {
    expect(transition("SCREENING", "ADD_NOTE", "STAFF")).toMatchObject({ familyVisible: false });
  });

  it("emails the family on every stage change it can see", () => {
    const silent = Object.entries(TRANSITIONS)
      .filter(([, row]) => row.familyVisible && row.to !== "SAME" && row.notification === null)
      .map(([command]) => command);
    expect(silent).toEqual([]);
  });
});

describe("COMMITTEE_STAGES", () => {
  it("holds the stages the committee acts on next, leaving the interview and registrasi ulang to their desks", () => {
    expect(COMMITTEE_STAGES.toSorted()).toEqual(
      [
        "PAYMENT_REVIEW",
        "DOCUMENTS_REVIEW",
        "SCREENING",
        "INTERVIEW_PENDING",
        "INTERVIEWED",
      ].toSorted(),
    );
  });
});

describe("a school that charges nothing", () => {
  it("sends a new application straight to documents", () => {
    expect(transition(null, "SUBMIT", "FAMILY", { registrationFee: 0 })).toMatchObject({
      ok: true,
      to: "DOCUMENTS_DUE",
    });
  });

  it("keeps the payment step wherever there is a fee", () => {
    expect(transition(null, "SUBMIT", "FAMILY", { registrationFee: 150_000 })).toMatchObject({
      ok: true,
      to: "PAYMENT_DUE",
    });
    expect(transition(null, "SUBMIT", "FAMILY")).toMatchObject({ ok: true, to: "PAYMENT_DUE" });
  });
});

describe("registrasi ulang parts", () => {
  const fresh = {
    newest: {},
    fee: 2_500_000,
    documentsListed: 3,
    documentsAsked: 2,
    hasAgreement: true,
  };

  it("starts every part on the family", () => {
    expect(partStates(fresh)).toEqual({ PAYMENT: "DUE", DOCUMENTS: "DUE", AGREEMENT: "DUE" });
  });

  it("counts a part the school does not ask for as done", () => {
    expect(partStates({ ...fresh, fee: 0, documentsAsked: 0 })).toMatchObject({
      PAYMENT: "DONE",
      DOCUMENTS: "DONE",
    });
  });

  it("waits on the school for a fee, documents or an agreement it has not set", () => {
    expect(
      partStates({
        ...fresh,
        fee: null,
        documentsListed: 0,
        documentsAsked: 0,
        hasAgreement: false,
      }),
    ).toEqual({ PAYMENT: "UNAVAILABLE", DOCUMENTS: "UNAVAILABLE", AGREEMENT: "UNAVAILABLE" });
  });

  it("reads each part from its newest step", () => {
    expect(
      partStates({
        ...fresh,
        newest: {
          PAYMENT: "REJECT_REREGISTRATION_PAYMENT",
          DOCUMENTS: "SUBMIT_REREGISTRATION",
          AGREEMENT: "ACCEPT_AGREEMENT",
        },
      }),
    ).toEqual({ PAYMENT: "RETURNED", DOCUMENTS: "SENT", AGREEMENT: "DONE" });
  });

  it("refuses a step its part is not ready for", () => {
    const parts: PartStates = { ...ALL_DONE, PAYMENT: "SENT" };
    expect(
      transition("REREGISTRATION", "UPLOAD_REREGISTRATION_PROOF", "FAMILY", { parts }),
    ).toEqual({ ok: false, refusal: "PART_NOT_READY" });
    expect(transition("REREGISTRATION", "ACCEPT_AGREEMENT", "FAMILY", { parts: ALL_DONE })).toEqual(
      { ok: false, refusal: "PART_NOT_READY" },
    );
  });

  it.each(["DUE", "SENT", "RETURNED", "UNAVAILABLE"] as const)(
    "refuses to enroll while one part is %s",
    (state) => {
      const parts: PartStates = { ...ALL_DONE, DOCUMENTS: state };
      expect(transition("REREGISTRATION", "CONFIRM_ENROLLMENT", "STAFF", { parts })).toEqual({
        ok: false,
        refusal: "PART_NOT_READY",
      });
    },
  );

  it("refuses a part step when nobody read the parts", () => {
    expect(transition("REREGISTRATION", "CONFIRM_ENROLLMENT", "STAFF")).toEqual({
      ok: false,
      refusal: "PART_NOT_READY",
    });
  });
});
