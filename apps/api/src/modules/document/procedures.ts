import { familyProcedure, staffProcedure } from "../../plugins/orpc.ts";
import {
  beginDocumentUpload,
  chooseInterviewMode,
  listDocumentQueue,
  loadDocumentsPage,
  openApplicationDocuments,
  saveDocument,
  screenApplication,
  sendDocumentResult,
  submitDocuments,
} from "./service.ts";

export const getDocumentsPageProcedure = familyProcedure.applicant.documents.get.handler(
  ({ input, context }) =>
    loadDocumentsPage(context.db, context.files, context.family, input.applicationId),
);

export const beginDocumentUploadProcedure = familyProcedure.applicant.documents.beginUpload.handler(
  ({ input, context }) => beginDocumentUpload(context.db, context.files, context.family, input),
);

export const saveDocumentProcedure = familyProcedure.applicant.documents.save.handler(
  ({ input, context }) => saveDocument(context.db, context.files, context.family, input),
);

export const chooseInterviewModeProcedure =
  familyProcedure.applicant.documents.chooseInterviewMode.handler(({ input, context }) =>
    chooseInterviewMode(context.db, context.family, input, context.meta, context.outbox),
  );

export const submitDocumentsProcedure = familyProcedure.applicant.documents.submit.handler(
  ({ input, context }) =>
    submitDocuments(context.db, context.family, input, context.meta, context.outbox),
);

export const listWaitingDocumentsProcedure = staffProcedure.staff.documents.listWaiting.handler(
  ({ input, context }) => listDocumentQueue(context.db, context.staff, input),
);

export const openApplicationDocumentsProcedure = staffProcedure.staff.documents.open.handler(
  ({ input, context }) =>
    openApplicationDocuments(
      context.db,
      context.files,
      context.staff,
      input.applicationId,
      context.meta,
    ),
);

export const sendDocumentResultProcedure = staffProcedure.staff.documents.sendResult.handler(
  ({ input, context }) =>
    sendDocumentResult(context.db, context.staff, input, context.meta, context.outbox),
);

export const screenApplicationProcedure = staffProcedure.staff.documents.screen.handler(
  ({ input, context }) =>
    screenApplication(context.db, context.staff, input, context.meta, context.outbox),
);
