import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  CheckedStatus,
  CheckStatusInput,
  FamilyApplication,
  FamilyApplicationSummary,
  ReusedKey,
  SubmitApplicationInput,
  SubmittedApplication,
  TooManyTries,
} from "./application.ts";
import {
  AddedNote,
  AddNoteInput,
  ApplicationRef,
  CommitteeApplication,
  CommitteeApplicationPage,
  CommitteeDashboard,
  ListApplicationsInput,
} from "./committee.ts";
import {
  AgreementVersion,
  AgreementVersionsInput,
  CycleSetup,
  NotReady,
  SaveCycleInput,
  UnfinishedApplications,
} from "./cycle-setup.ts";
import {
  ApplicationDecision,
  DecideInput,
  Decided,
  DecisionBoard,
  ListDecisionsInput,
} from "./decision.ts";
import {
  ApplicationToReview,
  BeginDocumentUploadInput,
  ChooseInterviewModeInput,
  DocumentsIncomplete,
  DocumentsPage,
  ListWaitingDocumentsInput,
  SaveDocumentInput,
  ScreenApplicationInput,
  SendDocumentResultInput,
  SubmitDocumentsInput,
  WaitingApplicationPage,
} from "./document.ts";
import {
  ApplicationInterviews,
  BusyInput,
  BusySlot,
  Interviewer,
  InterviewDeskPage,
  ListInterviewsInput,
  MissingWhere,
  RecordOutcomeInput,
  RescheduleInterviewInput,
  ScheduleInterviewsInput,
  ScheduleResult,
} from "./interview.ts";
import {
  BeginUploadInput,
  DecideProofInput,
  ListWaitingProofsInput,
  PaymentPage,
  PaymentRef,
  ProofToReview,
  SendProofInput,
  SignedUpload,
  WaitingProofPage,
} from "./payment.ts";
import {
  AcceptAgreementInput,
  AgreementPage,
  EnrolledExport,
  EnrollInput,
  EnrollResult,
  ExportEnrolledInput,
  ReregistrationBoard,
  WithdrawInput,
} from "./reregistration.ts";
import {
  AdmissionCycle,
  CreateCycleInput,
  CreateStaffInput,
  CycleRef,
  EmailTaken,
  PublicAdmissionCycle,
  SchoolKey,
  SetCycleStatusInput,
  SetStaffActiveInput,
  StaffProfile,
  StaffSummary,
  UpdateStaffInput,
} from "./schemas.ts";

export * from "./application.ts";
export * from "./committee.ts";
export * from "./cycle-setup.ts";
export * from "./decision.ts";
export * from "./document.ts";
export * from "./interview.ts";
export * from "./payment.ts";
export * from "./reregistration.ts";
export * from "./schemas.ts";

/**
 * The public contract, organised by audience: `public`, `applicant`, `staff`
 * and `admin`.
 *
 * `public.application` exists only on the parent app's host. Anything under
 * `applicant` needs a family session, which only the parent
 * app's host gives. Anything under `staff` needs an active staff session from
 * the committee app's host; anything under `admin` needs the ADMINISTRATOR
 * role on top. An application the family cannot see is NOT_FOUND. Failures
 * arrive as oRPC codes: UNAUTHORIZED, FORBIDDEN, NOT_FOUND and CONFLICT, plus
 * the codes a procedure declares with `errors`.
 */
export const contract = {
  public: {
    admission: {
      getCurrentCycle: oc
        .input(z.object({ schoolKey: SchoolKey }))
        .output(PublicAdmissionCycle.nullable()),
    },
    application: {
      /** NO_MATCH is the one answer to every miss, so it never says which part was wrong. */
      checkStatus: oc
        .input(CheckStatusInput)
        .output(CheckedStatus)
        .errors({
          NO_MATCH: { status: 404 },
          TOO_MANY_TRIES: { status: 429, data: TooManyTries },
        }),
    },
  },
  applicant: {
    applications: {
      list: oc.output(z.array(FamilyApplicationSummary)),
      get: oc.input(z.object({ applicationId: z.uuid() })).output(FamilyApplication),
      submit: oc
        .input(SubmitApplicationInput)
        .output(SubmittedApplication)
        .errors({
          REGISTRATION_CLOSED: { status: 409 },
          DUPLICATE_APPLICATION: { status: 409 },
          OPEN_IN_EARLIER_CYCLE: { status: 409 },
          TOO_MANY_CHILDREN: { status: 409 },
          IDEMPOTENCY_KEY_REUSED: { status: 409, data: ReusedKey },
        }),
      /** Any stage that has not ended. The committee sees who withdrew and when. */
      withdraw: oc
        .input(WithdrawInput)
        .output(z.void())
        .errors({ ALREADY_HANDLED: { status: 409 }, CONFLICT: { status: 409 } }),
    },
    /**
     * Only for a child whose acceptance is published. Anyone else gets
     * NOT_FOUND. The fee and the documents use `payments` and `documents`.
     */
    reregistration: {
      agreement: oc.input(z.object({ applicationId: z.uuid() })).output(AgreementPage),
      /** AGREEMENT_CHANGED: a newer version replaced the one on screen. */
      accept: oc
        .input(AcceptAgreementInput)
        .output(z.void())
        .errors({
          AGREEMENT_CHANGED: { status: 409 },
          ALREADY_HANDLED: { status: 409 },
          CONFLICT: { status: 409 },
        }),
    },
    payments: {
      get: oc.input(z.object({ applicationId: z.uuid() })).output(PaymentPage),
      beginUpload: oc.input(BeginUploadInput).output(SignedUpload),
      sendProof: oc
        .input(SendProofInput)
        .output(z.void())
        .errors({ UPLOAD_INCOMPLETE: { status: 409 }, CONFLICT: { status: 409 } }),
    },
    /**
     * An upload is saved on its own and moves nothing. `submit` is the one call
     * that hands the application to the committee.
     */
    documents: {
      get: oc.input(z.object({ applicationId: z.uuid() })).output(DocumentsPage),
      beginUpload: oc
        .input(BeginDocumentUploadInput)
        .output(SignedUpload)
        .errors({ ALREADY_HANDLED: { status: 409 }, FORBIDDEN: { status: 403 } }),
      save: oc
        .input(SaveDocumentInput)
        .output(z.void())
        .errors({
          UPLOAD_INCOMPLETE: { status: 409 },
          ALREADY_HANDLED: { status: 409 },
          CONFLICT: { status: 409 },
        }),
      chooseInterviewMode: oc
        .input(ChooseInterviewModeInput)
        .output(z.void())
        .errors({ ALREADY_HANDLED: { status: 409 }, CONFLICT: { status: 409 } }),
      submit: oc
        .input(SubmitDocumentsInput)
        .output(z.void())
        .errors({
          INCOMPLETE: { status: 409, data: DocumentsIncomplete },
          ALREADY_HANDLED: { status: 409 },
          CONFLICT: { status: 409 },
        }),
    },
  },
  staff: {
    me: {
      get: oc.output(StaffProfile),
    },
    dashboard: {
      get: oc.output(CommitteeDashboard),
    },
    /**
     * Reads answer NOT_FOUND for an application outside the caller's schools, as
     * for one that does not exist. Only `addNote` can be FORBIDDEN: a principal
     * reads but does not write.
     */
    applications: {
      list: oc.input(ListApplicationsInput).output(CommitteeApplicationPage),
      /** Writes nothing, because the app preloads it on hover. */
      get: oc.input(ApplicationRef).output(CommitteeApplication),
      /** Once per visit to an application's page. */
      recordView: oc.input(ApplicationRef).output(z.void()),
      addNote: oc.input(AddNoteInput).output(AddedNote),
    },
    payments: {
      listWaiting: oc.input(ListWaitingProofsInput).output(WaitingProofPage),
      open: oc.input(PaymentRef).output(ProofToReview),
      decide: oc
        .input(DecideProofInput)
        .output(z.void())
        .errors({ ALREADY_HANDLED: { status: 409 }, CONFLICT: { status: 409 } }),
    },
    /** The desk holds both jobs: checking documents and screening what passed. */
    documents: {
      listWaiting: oc.input(ListWaitingDocumentsInput).output(WaitingApplicationPage),
      open: oc.input(z.object({ applicationId: z.uuid() })).output(ApplicationToReview),
      sendResult: oc
        .input(SendDocumentResultInput)
        .output(z.void())
        .errors({ ALREADY_HANDLED: { status: 409 }, CONFLICT: { status: 409 } }),
      screen: oc
        .input(ScreenApplicationInput)
        .output(z.void())
        .errors({ ALREADY_HANDLED: { status: 409 }, CONFLICT: { status: 409 } }),
    },
    /** A clash is a warning, not a refusal. */
    interviews: {
      list: oc.input(ListInterviewsInput).output(InterviewDeskPage),
      open: oc.input(z.object({ applicationId: z.uuid() })).output(ApplicationInterviews),
      /** Active staff who cover at least one of the caller's schools. */
      interviewers: oc.output(z.array(Interviewer)),
      /** One interviewer's times that day, and half an hour either side of it, oldest first. */
      busy: oc.input(BusyInput).output(z.array(BusySlot)),
      schedule: oc
        .input(ScheduleInterviewsInput)
        .output(ScheduleResult)
        .errors({
          NEEDS_WHERE: { status: 409, data: MissingWhere },
          IN_THE_PAST: { status: 409 },
        }),
      reschedule: oc
        .input(RescheduleInterviewInput)
        .output(ScheduleResult)
        .errors({
          NEEDS_WHERE: { status: 409, data: MissingWhere },
          IN_THE_PAST: { status: 409 },
          ALREADY_HANDLED: { status: 409 },
        }),
      recordOutcome: oc
        .input(RecordOutcomeInput)
        .output(z.void())
        .errors({
          NOT_STARTED: { status: 409 },
          ALREADY_HANDLED: { status: 409 },
          CONFLICT: { status: 409 },
        }),
    },
    /**
     * A decision stays with the committee until the cycle's publish time.
     * PUBLISHED: the family already has it. PUBLISH_TIME_PASSED: saving would
     * tell the family at once, and the screen has not said so yet.
     * ALREADY_HANDLED: the application left the board, for example withdrawn.
     */
    decisions: {
      list: oc.input(ListDecisionsInput).output(DecisionBoard),
      open: oc.input(z.object({ applicationId: z.uuid() })).output(ApplicationDecision),
      decide: oc
        .input(DecideInput)
        .output(Decided)
        .errors({
          PUBLISHED: { status: 409 },
          PUBLISH_TIME_PASSED: { status: 409 },
          ALREADY_HANDLED: { status: 409 },
          CONFLICT: { status: 409 },
        }),
    },
    reregistration: {
      board: oc.output(ReregistrationBoard),
      /** Children whose parts are not all done are named back in `refused`, never an error. */
      enroll: oc.input(EnrollInput).output(EnrollResult),
      /** Writes an audit row with the filter and the row count. */
      exportEnrolled: oc.input(ExportEnrolledInput).output(EnrolledExport),
    },
  },
  admin: {
    cycles: {
      /** Newest registration window first. */
      list: oc.output(z.array(AdmissionCycle)),
      get: oc.input(CycleRef).output(CycleSetup),
      /** A draft that copies the bank, fees, documents and messages of the newest cycle. */
      create: oc.input(CreateCycleInput).output(AdmissionCycle),
      /**
       * PUBLISHED: a result is out, so the announcement time no longer moves.
       * IN_THE_PAST: decisions wait, and a past time would publish them at once.
       */
      save: oc
        .input(SaveCycleInput)
        .output(CycleSetup)
        .errors({
          PUBLISHED: { status: 409 },
          IN_THE_PAST: { status: 409 },
        }),
      /**
       * OPEN is refused until every gap that blocks opening is filled. ARCHIVED
       * is refused while an application has not reached an end stage, because
       * an archived cycle is read-only and could no longer set the registrasi
       * ulang fee and documents a child accepted later still needs.
       */
      setStatus: oc
        .input(SetCycleStatusInput)
        .output(AdmissionCycle)
        .errors({
          NOT_READY: { status: 409, data: NotReady },
          ANOTHER_CYCLE_OPEN: { status: 409 },
          UNFINISHED_APPLICATIONS: { status: 409, data: UnfinishedApplications },
        }),
    },
    agreements: {
      /** Every version of one school's agreement, newest first. */
      list: oc.input(AgreementVersionsInput).output(z.array(AgreementVersion)),
    },
    staff: {
      list: oc.output(z.array(StaffSummary)),
      create: oc
        .input(CreateStaffInput)
        .output(StaffSummary)
        .errors({ EMAIL_TAKEN: { status: 409, data: EmailTaken } }),
      update: oc
        .input(UpdateStaffInput)
        .output(StaffSummary)
        .errors({
          EMAIL_TAKEN: { status: 409, data: EmailTaken },
          LAST_ADMINISTRATOR: { status: 409 },
        }),
      setActive: oc
        .input(SetStaffActiveInput)
        .output(StaffSummary)
        .errors({ LAST_ADMINISTRATOR: { status: 409 } }),
    },
  },
};
