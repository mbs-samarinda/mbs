import { staffProcedure } from "../../plugins/orpc.ts";
import { decide, listDecisionBoard, openDecision } from "./service.ts";

export const listDecisionsProcedure = staffProcedure.staff.decisions.list.handler(
  ({ input, context }) => listDecisionBoard(context.db, context.staff, input),
);

export const openDecisionProcedure = staffProcedure.staff.decisions.open.handler(
  ({ input, context }) => openDecision(context.db, context.staff, input.applicationId),
);

export const decideProcedure = staffProcedure.staff.decisions.decide.handler(({ input, context }) =>
  decide(context.db, context.staff, input, context.meta, context.outbox),
);
