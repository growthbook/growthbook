import { describe, expect, it } from "vitest";
import { diffText } from "@/components/Reviews/diffText";

const json = (value: unknown) => JSON.stringify(value, null, 2);

describe("diffText", () => {
  it("copies each changed section under its on-screen title and sides", () => {
    const rule = { id: "fr_a", description: "Staff", enabled: true };
    expect(
      diffText({
        entityName: "checkout-flow",
        entityNoun: "Feature Flag",
        sides: { before: "Live · v1", after: "Draft · v3" },
        diffs: [
          {
            title: "Rule changed · production",
            a: json(rule),
            b: json({ ...rule, enabled: false }),
          },
          { title: "Unchanged", a: "1", b: "1" },
          { title: "Description", a: "", b: "New" },
        ],
      }),
    ).toBe(`Changes to Feature Flag "checkout-flow"

--- Rule changed · production (Live · v1)
+++ Rule changed · production (Draft · v3)
@@ -1,5 +1,5 @@
 {
   "id": "fr_a",
   "description": "Staff",
-  "enabled": true
+  "enabled": false
 }

--- Description (Live · v1)
+++ Description (Draft · v3)
@@ -0,0 +1,1 @@
+New`);
  });
});
