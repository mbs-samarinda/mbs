import { staffProcedure } from "../../plugins/orpc.ts";
import {
  listBusyTimes,
  listInterviewDesk,
  listInterviewersFor,
  openInterviews,
  recordOutcome,
  rescheduleInterview,
  scheduleInterviews,
} from "./service.ts";

export const listInterviewsProcedure = staffProcedure.staff.interviews.list.handler(
  ({ input, context }) => listInterviewDesk(context.db, context.staff, input),
);

export const openInterviewsProcedure = staffProcedure.staff.interviews.open.handler(
  ({ input, context }) => openInterviews(context.db, context.staff, input.applicationId),
);

export const listInterviewersProcedure = staffProcedure.staff.interviews.interviewers.handler(
  ({ context }) => listInterviewersFor(context.db, context.staff),
);

export const listBusyProcedure = staffProcedure.staff.interviews.busy.handler(
  ({ input, context }) => listBusyTimes(context.db, context.staff, input),
);

export const scheduleInterviewsProcedure = staffProcedure.staff.interviews.schedule.handler(
  ({ input, context }) =>
    scheduleInterviews(context.db, context.staff, input, context.meta, context.outbox),
);

export const rescheduleInterviewProcedure = staffProcedure.staff.interviews.reschedule.handler(
  ({ input, context }) =>
    rescheduleInterview(context.db, context.staff, input, context.meta, context.outbox),
);

export const recordOutcomeProcedure = staffProcedure.staff.interviews.recordOutcome.handler(
  ({ input, context }) =>
    recordOutcome(context.db, context.staff, input, context.meta, context.outbox),
);
