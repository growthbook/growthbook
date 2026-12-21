import React, { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { Theme } from "@radix-ui/themes";
import HoldoutSizeFields from "@/components/Holdout/HoldoutSizeFields";

function Form() {
  const [sizes, setSizes] = useState({
    holdoutSize: 0.05,
    measurementSize: 0.05,
  });
  return (
    <Theme>
      <HoldoutSizeFields sizes={sizes} onChange={setSizes} />
    </Theme>
  );
}

const input = (name: string) =>
  screen.getByRole("spinbutton", { name }) as HTMLInputElement;

describe("HoldoutSizeFields", () => {
  it("keeps a cleared field empty while the other one is typed in", () => {
    render(<Form />);

    fireEvent.change(input("Holdout size"), { target: { value: "" } });
    expect(input("Holdout size").value).toBe("");
    expect(
      screen.getByText("The holdout size must be greater than 0."),
    ).toBeInTheDocument();
    expect(input("Holdout size")).toHaveAttribute("aria-invalid", "true");
    expect(input("Measurement group size")).not.toHaveAttribute("aria-invalid");

    fireEvent.change(input("Measurement group size"), {
      target: { value: "20" },
    });
    expect(input("Holdout size").value).toBe("");
    expect(input("Measurement group size").value).toBe("20");
  });
});
