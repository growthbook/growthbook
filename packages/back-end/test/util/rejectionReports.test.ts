import { logger } from "back-end/src/util/logger";
import {
  reportRejection,
  resetRejectionReports,
} from "back-end/src/util/rejectionReports";

describe("reportRejection", () => {
  afterEach(() => resetRejectionReports());

  it("caps reports per operation, whatever their reasons", () => {
    const logError = jest.spyOn(logger, "error").mockImplementation();

    for (let i = 0; i < 50; i++) {
      reportRejection({
        operationId: "createThing",
        status: 400,
        reason: `body [field${i}] invalid_type`,
        route: "/things",
      });
    }

    expect(logError).toHaveBeenCalledTimes(20);
  });
});
