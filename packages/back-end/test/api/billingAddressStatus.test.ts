import { Response } from "express";
import { OrganizationInterface } from "shared/types/organization";
import {
  getBillingAddressStatus,
  updateCustomerData,
} from "back-end/src/controllers/subscription";
import {
  getCustomerDataFromServer,
  getLicense,
  updateCustomerDataFromServer,
} from "back-end/src/enterprise";
import { clearBillingAddressStatus } from "back-end/src/services/billingAddressStatus";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { setupApp } from "./api.setup";

// The license server, which reads and writes the address in Stripe, is
// external, as is the license data it serves
jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  getLicense: jest.fn(),
  getCustomerDataFromServer: jest.fn(),
  updateCustomerDataFromServer: jest.fn(),
}));

const mockGetLicense = getLicense as jest.Mock;
const mockGetCustomerData = getCustomerDataFromServer as jest.Mock;
const mockUpdateCustomerData = updateCustomerDataFromServer as jest.Mock;

const org = {
  id: "org_billing_address",
  name: "Billing Address",
  ownerEmail: "owner@example.com",
  url: "",
  dateCreated: new Date("2026-01-01"),
  licenseKey: "license_billing_address",
  invites: [],
  members: [
    {
      id: "u_admin",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
    {
      id: "u_collaborator",
      role: "collaborator",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const orbProLicense = {
  plan: "pro",
  stripeCustomerId: "cus_1",
  orbSubscription: { id: "orb_sub_1", status: "active" },
};

const fullAddress = {
  line1: "1 Main St",
  line2: null,
  city: "San Francisco",
  state: "CA",
  postal_code: "94103",
  country: "US",
};

setupApp();

function fakeReqRes<Body>(userId: string, body?: Body) {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  const req = {
    organization: org,
    userId,
    email: `${userId}@example.com`,
    name: userId,
    teams: [],
    body,
    log: { error: jest.fn() },
  } as unknown as AuthRequest<Body, null>;
  return { req, res };
}

async function getStatus(userId: string) {
  const { req, res } = fakeReqRes<null>(userId);
  await getBillingAddressStatus(req, res as unknown as Response);
  return {
    status: res.status.mock.calls[0]?.[0],
    body: res.json.mock.calls[0]?.[0],
  };
}

describe("GET /subscription/billing-address-status", () => {
  beforeEach(() => {
    mockGetLicense.mockReset().mockReturnValue(orbProLicense);
    mockGetCustomerData.mockReset();
    mockUpdateCustomerData.mockReset();
    clearBillingAddressStatus(org.id);
  });

  it("tells a member without billing permission only whether an address is needed", async () => {
    mockGetCustomerData.mockResolvedValue({
      name: "Billing Address",
      email: "billing@example.com",
      address: { country: "US", postal_code: null },
      taxConfig: { type: "us_ein", value: "12-3456789" },
    });

    const { status, body } = await getStatus("u_collaborator");

    expect(status).toBe(200);
    expect(body).toEqual({ needsBillingAddress: true });
  });

  it("doesn't call the license server for orgs that can't edit invoice details", async () => {
    for (const license of [
      null,
      { ...orbProLicense, vercelInstallationId: "icfg_1" },
      {
        plan: "pro",
        stripeCustomerId: "cus_1",
        stripeSubscription: { id: "sub_1", status: "active" },
      },
    ]) {
      mockGetLicense.mockReturnValue(license);

      const { body } = await getStatus("u_collaborator");

      expect(body).toEqual({ needsBillingAddress: false });
    }
    expect(mockGetCustomerData).not.toHaveBeenCalled();
  });

  it("reuses the answer until the org saves an address", async () => {
    mockGetCustomerData.mockResolvedValue({ address: null, taxConfig: {} });

    expect((await getStatus("u_collaborator")).body).toEqual({
      needsBillingAddress: true,
    });
    expect((await getStatus("u_admin")).body).toEqual({
      needsBillingAddress: true,
    });
    expect(mockGetCustomerData).toHaveBeenCalledTimes(1);

    const { req, res } = fakeReqRes("u_admin", {
      name: "Billing Address",
      email: "billing@example.com",
      address: fullAddress,
      taxConfig: {},
    });
    await updateCustomerData(req, res as unknown as Response);
    mockGetCustomerData.mockResolvedValue({
      address: fullAddress,
      taxConfig: {},
    });

    expect((await getStatus("u_collaborator")).body).toEqual({
      needsBillingAddress: false,
    });
    expect(mockGetCustomerData).toHaveBeenCalledTimes(2);
  });

  it("shares one license server call between overlapping requests", async () => {
    let resolve: (data: unknown) => void = () => {};
    mockGetCustomerData.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );

    const first = getStatus("u_collaborator");
    const second = getStatus("u_admin");
    resolve({ address: null, taxConfig: {} });

    expect((await first).body).toEqual({ needsBillingAddress: true });
    expect((await second).body).toEqual({ needsBillingAddress: true });
    expect(mockGetCustomerData).toHaveBeenCalledTimes(1);
  });

  it("doesn't keep an answer that was read before an address was saved", async () => {
    let resolve: (data: unknown) => void = () => {};
    mockGetCustomerData.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const beforeSave = getStatus("u_collaborator");

    const { req, res } = fakeReqRes("u_admin", {
      name: "Billing Address",
      email: "billing@example.com",
      address: fullAddress,
      taxConfig: {},
    });
    await updateCustomerData(req, res as unknown as Response);
    resolve({ address: null, taxConfig: {} });
    await beforeSave;

    mockGetCustomerData.mockResolvedValue({
      address: fullAddress,
      taxConfig: {},
    });
    expect((await getStatus("u_admin")).body).toEqual({
      needsBillingAddress: false,
    });
  });

  it("lets a later check retry after a license server call hangs", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    try {
      mockGetCustomerData.mockReturnValue(new Promise(() => {}));
      const stuck = getStatus("u_collaborator");
      await jest.advanceTimersByTimeAsync(10 * 1000);
      expect((await stuck).status).toBe(500);
    } finally {
      jest.useRealTimers();
    }

    mockGetCustomerData.mockResolvedValue({ address: null, taxConfig: {} });
    expect((await getStatus("u_collaborator")).body).toEqual({
      needsBillingAddress: true,
    });
  });

  it("keeps license server errors out of the response", async () => {
    mockGetCustomerData.mockRejectedValue(
      new Error("No license or customer id found"),
    );

    const { status, body } = await getStatus("u_collaborator");

    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("customer id");
  });
});
