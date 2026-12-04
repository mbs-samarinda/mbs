import {
  createCycleProcedure,
  getCurrentCycleProcedure,
  getCycleProcedure,
  listAgreementVersionsProcedure,
  listCyclesProcedure,
  saveCycleProcedure,
  setCycleStatusProcedure,
} from "./modules/admission/procedures.ts";
import {
  addNoteProcedure,
  checkStatusProcedure,
  getCommitteeApplicationProcedure,
  getDashboardProcedure,
  listCommitteeApplicationsProcedure,
  recordViewProcedure,
  getFamilyApplicationProcedure,
  listFamilyApplicationsProcedure,
  submitApplicationProcedure,
} from "./modules/application/procedures.ts";
import {
  decideProcedure,
  listDecisionsProcedure,
  openDecisionProcedure,
} from "./modules/decision/procedures.ts";
import {
  beginDocumentUploadProcedure,
  chooseInterviewModeProcedure,
  getDocumentsPageProcedure,
  listWaitingDocumentsProcedure,
  openApplicationDocumentsProcedure,
  saveDocumentProcedure,
  screenApplicationProcedure,
  sendDocumentResultProcedure,
  submitDocumentsProcedure,
} from "./modules/document/procedures.ts";
import {
  listBusyProcedure,
  listInterviewersProcedure,
  listInterviewsProcedure,
  openInterviewsProcedure,
  recordOutcomeProcedure,
  rescheduleInterviewProcedure,
  scheduleInterviewsProcedure,
} from "./modules/interview/procedures.ts";
import {
  beginProofUploadProcedure,
  decideProofProcedure,
  getPaymentPageProcedure,
  listWaitingProofsProcedure,
  openProofProcedure,
  sendProofProcedure,
} from "./modules/payment/procedures.ts";
import {
  acceptAgreementProcedure,
  enrollProcedure,
  exportEnrolledProcedure,
  getAgreementProcedure,
  reregistrationBoardProcedure,
  withdrawProcedure,
} from "./modules/reregistration/procedures.ts";
import {
  createStaffProcedure,
  getMeProcedure,
  listStaffProcedure,
  setStaffActiveProcedure,
  updateStaffProcedure,
} from "./modules/staff/procedures.ts";

/** Mirrors the contract, as far as every host serves it. */
export const router = {
  public: {
    admission: {
      getCurrentCycle: getCurrentCycleProcedure,
    },
  },
  applicant: {
    applications: {
      list: listFamilyApplicationsProcedure,
      get: getFamilyApplicationProcedure,
      submit: submitApplicationProcedure,
      withdraw: withdrawProcedure,
    },
    reregistration: {
      agreement: getAgreementProcedure,
      accept: acceptAgreementProcedure,
    },
    payments: {
      get: getPaymentPageProcedure,
      beginUpload: beginProofUploadProcedure,
      sendProof: sendProofProcedure,
    },
    documents: {
      get: getDocumentsPageProcedure,
      beginUpload: beginDocumentUploadProcedure,
      save: saveDocumentProcedure,
      chooseInterviewMode: chooseInterviewModeProcedure,
      submit: submitDocumentsProcedure,
    },
  },
  staff: {
    me: {
      get: getMeProcedure,
    },
    dashboard: {
      get: getDashboardProcedure,
    },
    applications: {
      list: listCommitteeApplicationsProcedure,
      get: getCommitteeApplicationProcedure,
      recordView: recordViewProcedure,
      addNote: addNoteProcedure,
    },
    payments: {
      listWaiting: listWaitingProofsProcedure,
      open: openProofProcedure,
      decide: decideProofProcedure,
    },
    documents: {
      listWaiting: listWaitingDocumentsProcedure,
      open: openApplicationDocumentsProcedure,
      sendResult: sendDocumentResultProcedure,
      screen: screenApplicationProcedure,
    },
    interviews: {
      list: listInterviewsProcedure,
      open: openInterviewsProcedure,
      interviewers: listInterviewersProcedure,
      busy: listBusyProcedure,
      schedule: scheduleInterviewsProcedure,
      reschedule: rescheduleInterviewProcedure,
      recordOutcome: recordOutcomeProcedure,
    },
    decisions: {
      list: listDecisionsProcedure,
      open: openDecisionProcedure,
      decide: decideProcedure,
    },
    reregistration: {
      board: reregistrationBoardProcedure,
      enroll: enrollProcedure,
      exportEnrolled: exportEnrolledProcedure,
    },
  },
  admin: {
    cycles: {
      list: listCyclesProcedure,
      get: getCycleProcedure,
      create: createCycleProcedure,
      save: saveCycleProcedure,
      setStatus: setCycleStatusProcedure,
    },
    agreements: {
      list: listAgreementVersionsProcedure,
    },
    staff: {
      list: listStaffProcedure,
      create: createStaffProcedure,
      update: updateStaffProcedure,
      setActive: setStaffActiveProcedure,
    },
  },
};

/** The parent app's host serves everything, the lookup without an account included. */
export const familyRouter = {
  ...router,
  public: {
    ...router.public,
    application: {
      checkStatus: checkStatusProcedure,
    },
  },
};
