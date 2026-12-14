import { OrganizationInterface } from "shared/types/organization";
import { isDataRetentionOptInBlocked } from "back-end/src/services/dataRetentionTracking";
import { getBackendFeatureValue } from "back-end/src/services/growthbook";

// The flag comes from GrowthBook's CDN, an external service
jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: jest.fn(),
}));
const flagMock = getBackendFeatureValue as jest.Mock;

const org = (enabled: boolean): OrganizationInterface => ({
  id: "org_1",
  url: "",
  dateCreated: new Date(),
  name: "Test org",
  ownerEmail: "test@test.com",
  members: [],
  invites: [],
  settings: { productAnalyticsResultRetentionEnabled: enabled },
});
const on = { productAnalyticsResultRetentionEnabled: true };
const off = { productAnalyticsResultRetentionEnabled: false };

describe("isDataRetentionOptInBlocked", () => {
  it("blocks a Cloud org from opting in while its flag is off", () => {
    flagMock.mockReturnValue(false);
    expect(isDataRetentionOptInBlocked(org(false), on, true)).toBe(true);
  });

  it("lets a Cloud org opt in once its flag is on", () => {
    flagMock.mockReturnValue(true);
    expect(isDataRetentionOptInBlocked(org(false), on, true)).toBe(false);
  });

  it("always lets an org opt out or save other settings", () => {
    flagMock.mockReturnValue(false);
    expect(isDataRetentionOptInBlocked(org(true), off, true)).toBe(false);
    expect(isDataRetentionOptInBlocked(org(true), on, true)).toBe(false);
  });

  it("blocks turning on the AI chats policy too while the flag is off", () => {
    flagMock.mockReturnValue(false);
    const aiChatsOn = { aiChatRetentionEnabled: true };
    expect(isDataRetentionOptInBlocked(org(false), aiChatsOn, true)).toBe(true);
    flagMock.mockReturnValue(true);
    expect(isDataRetentionOptInBlocked(org(false), aiChatsOn, true)).toBe(
      false,
    );
  });

  it("never blocks a self-hosted install", () => {
    flagMock.mockReturnValue(false);
    expect(isDataRetentionOptInBlocked(org(false), on, false)).toBe(false);
  });
});
