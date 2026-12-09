import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { vi } from "vitest";
import { SimulateFeatureValues } from "@/components/Archetype/SimulateFeatureValues";

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock("@/services/auth", () => ({ useAuth: () => ({ apiCall }) }));
vi.mock("@/services/features", () => ({
  useEnvironments: () => [{ id: "dev" }],
}));
vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: () => ({ project: "" }),
}));
vi.mock("@/hooks/useFeatureMetaInfo", () => ({
  useFeatureMetaInfo: () => ({
    features: [{ id: "flag", tags: [] }],
    loading: false,
  }),
}));
vi.mock("@/hooks/usePermissionsUtils", () => ({
  default: () => ({ canCreateArchetype: () => true }),
}));
vi.mock("@/services/UserContext", () => ({
  useUser: () => ({
    hasCommercialFeature: () => true,
    getOwnerDisplay: () => "",
  }),
}));
vi.mock("@/services/search", () => ({
  useSearch: ({ items }: { items: unknown[] }) => ({
    items: [...items],
    searchInputProps: {},
    SortableTH: ({ children }: { children: React.ReactNode }) => (
      <th>{children}</th>
    ),
  }),
}));
vi.mock("@/components/Tags/TagsFilter", () => ({
  default: () => null,
  filterByTags: (items: unknown[]) => items,
  useTagsFilter: () => ({ tags: [] }),
}));
vi.mock("@/components/Tags/SortedTags", () => ({ default: () => null }));
vi.mock("@/components/Forms/Field", () => ({ default: () => null }));
vi.mock("@/components/Forms/SelectField", () => ({ default: () => null }));
vi.mock("@/components/Archetype/SimulateFeatureModal", () => ({
  default: () => null,
}));
vi.mock("@/components/Features/ValueDisplay", () => ({
  ArchetypeValueDisplay: () => "matched",
}));
vi.mock("@/ui/Link", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));
vi.mock("@/ui/Callout", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/ui/Button", () => ({
  default: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick: () => void;
  }) => <button onClick={onClick}>{children}</button>,
}));
vi.mock("@/ui/Switch", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: boolean;
    onChange: (value: boolean) => void;
  }) => <button onClick={() => onChange(!value)}>Toggle hashing</button>,
}));

it("keeps an in-flight result when unrelated UI state changes", async () => {
  let resolve!: (value: unknown) => void;
  apiCall.mockReset().mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  render(<SimulateFeatureValues archetypes={[]} />);
  await waitFor(() => expect(apiCall).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Set Attributes" }));
  expect(apiCall).toHaveBeenCalledTimes(1);
  resolve({ results: [{ flag: { env: "dev", result: { value: true } } }] });
  expect(await screen.findByText("matched")).toBeTruthy();
});

it("ignores a stale result when returning to the previous inputs", async () => {
  const result = {
    results: [{ flag: { env: "dev", result: { value: true } } }],
  };
  let resolve!: (value: unknown) => void;
  apiCall
    .mockReset()
    .mockResolvedValueOnce(result)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  render(<SimulateFeatureValues archetypes={[]} />);
  await screen.findByText("matched");
  fireEvent.click(screen.getByRole("button", { name: "Toggle hashing" }));
  await waitFor(() => expect(apiCall).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "Toggle hashing" }));
  await act(async () => resolve(result));
  expect(apiCall).toHaveBeenCalledTimes(2);
});
