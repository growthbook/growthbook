import {
  FREE_PASSWORD_FAILURES,
  MAX_PASSWORD_RETRY_DELAY_SECONDS,
  formatRetryWait,
  getPasswordRetryDelaySeconds,
} from "back-end/src/util/passwordAttempts";

describe("getPasswordRetryDelaySeconds", () => {
  it("does not delay the first few failures", () => {
    for (let i = 0; i < FREE_PASSWORD_FAILURES; i++) {
      expect(getPasswordRetryDelaySeconds(i)).toBe(0);
    }
  });

  it("doubles the delay after that", () => {
    expect(getPasswordRetryDelaySeconds(FREE_PASSWORD_FAILURES)).toBe(1);
    expect(getPasswordRetryDelaySeconds(FREE_PASSWORD_FAILURES + 1)).toBe(2);
    expect(getPasswordRetryDelaySeconds(FREE_PASSWORD_FAILURES + 4)).toBe(16);
  });

  it("caps the delay", () => {
    expect(getPasswordRetryDelaySeconds(FREE_PASSWORD_FAILURES + 20)).toBe(
      MAX_PASSWORD_RETRY_DELAY_SECONDS,
    );
    expect(getPasswordRetryDelaySeconds(10000)).toBe(
      MAX_PASSWORD_RETRY_DELAY_SECONDS,
    );
  });
});

describe("formatRetryWait", () => {
  it("uses seconds under a minute", () => {
    expect(formatRetryWait(1)).toBe("1 second");
    expect(formatRetryWait(45)).toBe("45 seconds");
  });

  it("rounds up to whole minutes from a minute on", () => {
    expect(formatRetryWait(60)).toBe("1 minute");
    expect(formatRetryWait(61)).toBe("2 minutes");
    expect(formatRetryWait(900)).toBe("15 minutes");
  });
});
