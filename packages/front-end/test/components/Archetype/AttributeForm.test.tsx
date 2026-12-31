import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchetypeAttributeValues } from "shared/types/archetype";
import AttributeForm from "@/components/Archetype/AttributeForm";
import useOrgSettings from "@/hooks/useOrgSettings";
import { RadixTheme } from "@/services/RadixTheme";

vi.mock("@/hooks/useOrgSettings");

const country = { property: "country", datatype: "string" as const };
const isAdmin = { property: "isAdmin", datatype: "boolean" as const };

const saved = () => JSON.parse(screen.getByRole("status").textContent ?? "");

function Form({ initial }: { initial: ArchetypeAttributeValues }) {
  const [values, setValues] = useState(initial);
  return (
    <RadixTheme>
      <AttributeForm attributeValues={values} onChange={setValues} />
      <output>{JSON.stringify(values)}</output>
    </RadixTheme>
  );
}

describe("AttributeForm", () => {
  beforeEach(() => {
    window.matchMedia ??= vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  it("keeps attributes the organization doesn't list when it opens", () => {
    vi.mocked(useOrgSettings).mockReturnValue({ attributeSchema: [country] });
    render(<Form initial={{ legacy: "a" }} />);
    expect(saved()).toEqual({ legacy: "a" });
  });

  it("keeps them when it adds defaults and when a field changes", () => {
    vi.mocked(useOrgSettings).mockReturnValue({
      attributeSchema: [country, isAdmin],
    });
    render(<Form initial={{ legacy: "a", country: "US" }} />);
    expect(saved()).toEqual({ legacy: "a", country: "US", isAdmin: false });

    fireEvent.change(screen.getByDisplayValue("US"), {
      target: { value: "FR" },
    });
    expect(saved()).toEqual({ legacy: "a", country: "FR", isAdmin: false });
  });
});
