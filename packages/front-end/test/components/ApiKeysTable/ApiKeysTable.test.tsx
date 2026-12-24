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
  onRotate,
}: {
  initial: ApiKeyInterface;
  afterRotate?: ApiKeyInterface;
  onRotate?: (
    previousKeyExpiresAt: ApiKeyInterface["previousKeyExpiresAt"],
  ) => void;
}) {
  const [key, setKey] = useState(initial);
  return (
    <Theme>
      <ApiKeysTable
        keys={[key]}
        canDeleteKeys
        onDelete={() => async () => {}}
        onRotate={async ({ previousKeyExpiresAt }) => {
          onRotate?.(previousKeyExpiresAt);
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

// jsdom has no scrollTo.
Element.prototype.scrollTo = vi.fn();

afterEach(cleanup);

describe("the Rotate dialog", () => {
  it("warns while an earlier secret still works", async () => {
    render(<Table initial={apiKey({ previousKeyExpiresAt: fromNow(24) })} />);
    await openRotate();
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it.each([
    { when: "the key was never rotated", previous: {} },
    {
      when: "the earlier secret already stopped",
      previous: { previousKeyExpiresAt: fromNow(-1) },
    },
  ])("doesn't warn when $when", async ({ previous }) => {
    render(<Table initial={apiKey(previous)} />);
    await openRotate();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("sends the stop time it saw even when this clock is past it", async () => {
    const onRotate = vi.fn();
    const previousKeyExpiresAt = fromNow(-0.05);
    render(
      <Table onRotate={onRotate} initial={apiKey({ previousKeyExpiresAt })} />,
    );
    await openRotate();
    fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
    await waitFor(() =>
      expect(onRotate).toHaveBeenCalledWith(previousKeyExpiresAt),
    );
  });

  it("only stops the previous secret after warning about it", async () => {
    const onRotate = vi.fn();
    const previousKeyExpiresAt = fromNow(24);
    render(
      <Table
        onRotate={onRotate}
        initial={apiKey()}
        afterRotate={apiKey({ previousKeyExpiresAt })}
      />,
    );
    await openRotate();
    expect(screen.queryByText(WARNING)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
    await waitFor(() => expect(screen.getByText(WARNING)).toBeTruthy());
    expect(onRotate).toHaveBeenLastCalledWith(undefined);

    const rotate = screen.getByRole<HTMLButtonElement>("button", {
      name: "Rotate",
    });
    await waitFor(() => expect(rotate.disabled).toBe(false));
    fireEvent.click(rotate);
    await waitFor(() =>
      expect(onRotate).toHaveBeenLastCalledWith(previousKeyExpiresAt),
    );
  });
});
