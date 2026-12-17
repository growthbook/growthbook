import { logger } from "back-end/src/util/logger";
import { reportRejection } from "back-end/src/util/rejectionReports";

describe("reportRejection", () => {
  it("caps reports per operation even when every message differs", () => {
    const logError = jest.spyOn(logger, "error").mockImplementation();

    for (let i = 0; i < 50; i++) {
      reportRejection({
        operationId: "createThing",
        status: 400,
        reason: `Fact Table ft_${i} isn't in this Project`,
        path: "/things",
      });
    }

    expect(logError).toHaveBeenCalledTimes(20);
  });
});
