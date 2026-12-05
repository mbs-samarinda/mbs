import { familyProcedure, staffProcedure } from "../../plugins/orpc.ts";
import { withdraw } from "../application/service.ts";
import {
  acceptAgreement,
  enroll,
  exportEnrolled,
  loadAgreementPage,
  loadBoard,
} from "./service.ts";

export const withdrawProcedure = familyProcedure.applicant.applications.withdraw.handler(
  ({ input, context }) => withdraw(context.db, context.family, input, context.meta, context.outbox),
);

export const getAgreementProcedure = familyProcedure.applicant.reregistration.agreement.handler(
  ({ input, context }) => loadAgreementPage(context.db, context.family, input.applicationId),
);

export const acceptAgreementProcedure = familyProcedure.applicant.reregistration.accept.handler(
  ({ input, context }) =>
    acceptAgreement(context.db, context.family, input, context.meta, context.outbox),
);

export const reregistrationBoardProcedure = staffProcedure.staff.reregistration.board.handler(
  ({ context }) => loadBoard(context.db, context.staff),
);

export const enrollProcedure = staffProcedure.staff.reregistration.enroll.handler(
  ({ input, context }) => enroll(context.db, context.staff, input, context.meta, context.outbox),
);

export const exportEnrolledProcedure = staffProcedure.staff.reregistration.exportEnrolled.handler(
  ({ input, context }) => exportEnrolled(context.db, context.staff, input, context.meta),
);
