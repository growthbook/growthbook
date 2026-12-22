import { useState } from "react";
import { Theme } from "@radix-ui/themes";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyInterface } from "shared/types/apikey";
import { ApiKeysTable } from "@/components/ApiKeysTable/ApiKeysTable";

vi.mock("next/router", () => ({
  useRouter: () => ({ query: {}, pathname: "/settings/keys", asPath: "" }),
}));
vi.mock("@/services/track");
vi.mock("@/services/UserContext", () => ({
  useUser: () => ({
    organization: { id: "org_1", settings: {} },
    userId: "u_1",
    users: new Map(),
    settings: {},
  }),
}));
vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: () => ({ getProjectById: () => null }),
}));
vi.mock("@/hooks/usePermissionsUtils", () => ({
  default: () => ({
    canCreateApiKey: () => true,
    canUpdateApiKey: () => true,
    canDeleteApiKey: () => true,
  }),
}));

const HOUR = 60 * 60 * 1000;
const fromNow = (hours: number) => new Date(Date.now() + hours * HOUR);

const apiKey = (previous: Partial<ApiKeyInterface> = {}) =>
  ({
    id: "key_1",
    key: "",
    description: "CI",
    organization: "org_1",
    dateCreated: new Date("2026-01-01"),
    secret: true,
    role: "admin",
    limitAccessByEnvironment: false,
    environments: [],
    ...previous,
  }) as ApiKeyInterface;

function Table({
  initial,
  afterRotate = initial,
}: {
  initial: ApiKeyInterface;
  afterRotate?: ApiKeyInterface;
}) {
  const [key, setKey] = useState(initial);
  return (
    <Theme>
      <ApiKeysTable
        keys={[key]}
        canDeleteKeys
        onDelete={() => async () => {}}
        onReveal={() => async () => ""}
        onRotate={async () => {
          setKey(afterRotate);
          throw new Error("Network error");
        }}
      />
    </Theme>
  );
}

const WARNING = /Rotating again immediately stops the previous secret/;

async function openRotate() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Actions for CI" }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByText("Rotate key"));
  await screen.findByText("Rotate API Key");
}

afterEach(cleanup);

describe("the Rotate dialog", () => {
  it("warns while an earlier secret still works", async () => {
    render(<Table initial={apiKey({ previousKeyExpiresAt: fromNow(24) })} />);
    await openRotate();
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it.each([
    ["the key was never rotated", {}],
    [
      "the earlier secret already stopped",
      { previousKeyExpiresAt: fromNow(-1) },
    ],
  ])("doesn't warn when %s", async (_when, previous) => {
    render(<Table initial={apiKey(previous)} />);
    await openRotate();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("warns before a retry when the first rotation went through", async () => {
    render(
      <Table
        initial={apiKey()}
        afterRotate={apiKey({ previousKeyExpiresAt: fromNow(24) })}
      />,
    );
    await openRotate();
    expect(screen.queryByText(WARNING)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
    await waitFor(() => expect(screen.getByText(WARNING)).toBeTruthy());
  });
});
