import { renderHook } from "@testing-library/react";
import { describe, it, beforeEach, vi, expect } from "vitest";
import type { CustomField } from "shared/types/custom-fields";
import { useReconciledCustomFields } from "@/hooks/useReconciledCustomFields";
import { useUser } from "@/services/UserContext";
import { useCustomFields } from "@/hooks/useCustomFields";

vi.mock("@/services/UserContext");
vi.mock("@/hooks/useCustomFields");

const releaseId: CustomField = {
  id: "release_id",
  name: "Release ID",
  type: "text",
  sections: ["phase"],
  projects: [],
  required: false,
  defaultValue: "r-default",
  dateCreated: new Date(),
  dateUpdated: new Date(),
};

describe("useReconciledCustomFields", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // @ts-expect-error "partial test mock"
    vi.mocked(useUser).mockReturnValue({ hasCommercialFeature: () => true });
    vi.mocked(useCustomFields).mockReturnValue([releaseId]);
  });

  it("keeps values for fields that aren't offered when asked to", () => {
    const setValue = vi.fn();
    const { result } = renderHook(() =>
      useReconciledCustomFields({
        section: "phase",
        value: { release_id: "r-1", deleted_field: "x" },
        setValue,
        keepUnavailableValues: true,
      }),
    );
    expect(setValue).not.toHaveBeenCalled();
    expect(result.current.value).toEqual({
      release_id: "r-1",
      deleted_field: "x",
    });
  });

  it("drops values for fields that aren't offered by default", () => {
    const setValue = vi.fn();
    renderHook(() =>
      useReconciledCustomFields({
        section: "phase",
        value: { release_id: "r-1", deleted_field: "x" },
        setValue,
      }),
    );
    expect(setValue).toHaveBeenCalledWith({ release_id: "r-1" });
  });

  it("leaves fields without a stored value unset when not seeding", () => {
    const setValue = vi.fn();
    const { result } = renderHook(() =>
      useReconciledCustomFields({
        section: "phase",
        value: {},
        setValue,
        seedMissingValues: false,
      }),
    );
    expect(setValue).not.toHaveBeenCalled();
    expect(result.current.value).toEqual({});
  });

  it("offers no fields and leaves the value alone when disabled", () => {
    const setValue = vi.fn();
    const { result } = renderHook(() =>
      useReconciledCustomFields({
        section: "phase",
        value: {},
        setValue,
        disabled: true,
      }),
    );
    expect(setValue).not.toHaveBeenCalled();
    expect(result.current.availableFields).toEqual([]);
  });
});
