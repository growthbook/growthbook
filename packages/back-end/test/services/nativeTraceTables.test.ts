import type {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import {
  createFactTablePropsValidator,
  postFactMetricBodyFields,
} from "shared/validators";
import type { ReqContext } from "back-end/types/request";
import "back-end/src/services/context";
import { getCreateMetricPropsFromBody } from "back-end/src/api/fact-metrics/postFactMetric";
import { FactMetricModel } from "back-end/src/models/FactMetricModel";
import {
  modelCallMetrics,
  traceMappingSchema,
  traceTables,
} from "back-end/src/services/nativeTraceTables";
describe("managed trace tables", () => {
  it("provisions Spans first and keeps its identity when AI arrives", () => {
    const regular = traceTables("d", ["p"], {}, false);
    const both = traceTables("d", ["p"], {}, true);
    expect(regular).toHaveLength(1);
    expect(regular[0]).toEqual(both[0]);
    expect(both.map((t) => t.name)).toEqual(["Spans", "Model Calls"]);
    for (const t of both) {
      expect(t).toMatchObject({
        managedBy: "api",
        datasource: "d",
        projects: ["p"],
      });
      createFactTablePropsValidator.parse(t);
      for (const col of t.columns ?? [])
        expect(t.sql).toContain("AS " + col.column);
    }
  });
  it("rejects malformed mappings and handles custom scope without changing general spans", () => {
    expect(traceMappingSchema.safeParse({ user: "a.b()" }).success).toBe(false);
    expect(
      traceMappingSchema.safeParse({ scope: " ", rawSql: "x" }).success,
    ).toBe(false);
    const [spans, calls] = traceTables(
      "d",
      [],
      { conversation: "custom.session", scope: "test" },
      true,
    );
    expect(spans.sql).toContain("'custom.session'");
    expect(spans.sql).not.toContain("ScopeName =");
    expect(calls.sql).toContain("ScopeName =");
  });
  it("defines valid metrics on columns Model Calls has", async () => {
    const table = {
      ...traceTables("d", ["p"], {}, true)[1],
      filters: [],
    } as unknown as FactTableInterface;
    const columns = table.columns.map((c) => c.column);
    const context = {
      org: { id: "org" },
      hasPremiumFeature: () => true,
    } as unknown as ReqContext;
    for (const { id, ...metric } of modelCallMetrics(["p"])) {
      expect(id).toMatch(/^fact__/);
      postFactMetricBodyFields.parse(metric);
      const props = await getCreateMetricPropsFromBody(
        metric,
        context.org,
        async () => table,
      );
      await FactMetricModel.validateFactMetric(
        { ...props, id } as FactMetricInterface,
        null,
        new Map([[table.id, table]]),
        context,
      );
      for (const ref of [metric.numerator, metric.denominator]) {
        if (ref?.column && !ref.column.startsWith("$$"))
          expect(columns).toContain(ref.column);
        for (const f of ref?.rowFilters ?? [])
          expect(columns).toContain(f.column);
      }
    }
  });
});
