import { describe, it, expect } from "vitest";
import { modelCallsQuery, spansQuery, traceQuery } from "shared/nativeTraces";
describe("native trace SQL", () => {
  it("keeps every span type and applies scope only to model calls", () => {
    const mapping = { scope: "demo", user: "app.uid" };
    expect(spansQuery(mapping)).toContain("'app.uid'");
    expect(spansQuery(mapping)).not.toContain("ScopeName =");
    expect(spansQuery(mapping)).not.toContain("call_candidate");
    expect(modelCallsQuery(mapping)).toContain("ScopeName =");
  });
  it("reads content only when inspecting a span", () => {
    const selection = { traceId: "123", environment: "production's QA" };
    expect(traceQuery()).not.toContain("FullSpan");
    expect(traceQuery(selection)).not.toContain("FullSpan");
    expect(traceQuery({ ...selection, spanId: "a" })).toContain("FullSpan");
    expect(traceQuery(selection)).not.toContain(selection.environment);
  });
  it("limits overrides to typed paths with fallback for trimmed values", () => {
    expect(() => modelCallsQuery({ user: "foo()" })).toThrow();
    const query = modelCallsQuery({
      user: "metadata.user_id",
      scope: "provider's scope",
    });
    expect(query).toContain("TruncatedKeys, 'metadata.user_id'");
    expect(query).toContain("FullSpan, 'SpanAttributes', 'metadata.user_id'");
    expect(query).not.toContain("provider's scope");
  });
  it("adds cached tokens to input counts that leave them out", () => {
    const sql = modelCallsQuery();
    expect(sql).toContain("has(QualityFlags,'input_excludes_cache')");
    expect(sql).toContain("if(disputed,NULL,full_input) AS input_tokens");
    expect(sql).toContain("if(excludes_cache,NULL,ReportedTotalTokens)");
  });
  it("deduplicates span identity before resolving calls or filtering the final window", () => {
    const sql = modelCallsQuery();
    expect(
      sql.indexOf("LIMIT 1 BY Organization, Environment, TraceId, SpanId"),
    ).toBeLessThan(sql.indexOf("UsageRole='call_candidate'"));
    expect(sql).toContain("ProviderResponseId != ''");
    expect(sql).not.toContain("ambiguous");
    expect(sql).not.toContain("neighbors");
    expect(sql).toContain("AS repeated_response_id");
    expect(sql).not.toContain("copy_rank");
    expect(sql).not.toContain("1024");
    expect(sql).not.toContain("FullSpan");
    expect(modelCallsQuery({}, true)).toContain("AS missing_usage");
  });
});
