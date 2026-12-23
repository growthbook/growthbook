import { testCustomHookValidator } from "shared/validators";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { runCustomHookTest } from "back-end/src/enterprise/sandbox/sandbox-eval";
import {
  assertCanTestCustomHook,
  assertCustomHooksAvailable,
} from "./validations";

export const testCustomHook = createApiRequestHandler(testCustomHookValidator)(
  async (req) => {
    assertCustomHooksAvailable(req.context);

    const {
      functionBody,
      functionArgs,
      originalFunctionArgs,
      entityType,
      entityId,
    } = req.body;

    await assertCanTestCustomHook(req.context, entityType, entityId);

    return runCustomHookTest(
      functionBody,
      functionArgs ?? {},
      originalFunctionArgs,
    );
  },
);
