# Exhaustive test rewrite

The second experiment measures how much work we can remove from exhaustive checks while keeping the same inputs and observable behavior.

## Condition warnings

In `packages/front-end/test/conditionWarnings.test.ts`, cover all 3,672 ordered pairs and 107,280 ordered triples of rows in the seven SWEEPS families. Include repeats and permutations. Use field x and the supplied attribute metadata. Evaluate each warning against actual SDK behavior for every supplied sample, with missing x for undefined and the saved groups g1 = [a, b] and g2 = [b, c]. Use the existing plain or list sample domain as appropriate. The reference is the result of serializing the AND group through condToJson and evaluating it with evalCondition.

- Every conflict requires that no sample matches. For every redundant warning, removing the indicated row must preserve the exact set of matching samples.
- Every partial warning must preserve that set after removing the reported unmatchable values from the implicated $in or $ini rows (both the warned row and its counterpart). Match values by their original or lowercased spelling.
- For families marked complete, also check missing warnings. An unsatisfiable pair requires conflict. Otherwise if dropping either row changes nothing, require redundant. Otherwise if dropping any individual value from an inclusive list changes nothing, require partial.
- In those same complete families, triples matching nobody require conflict unless a case-insensitive inclusion or exclusion operator is present. That exception applies only to missing conflicts. Every warning emitted still has to be sound.

A failure should identify the attribute family, operators, values and incorrect or missing warning. The separate prerequisite and saved-group targeting tests are outside this rewrite.

## Saved-group payloads

In `packages/back-end/test/payloadSavedGroupScope.test.ts`, exercise the full seeded organization and all three formats (inline, referencesV1 and referencesV2). Compare what an SDK receives, ignoring only the build timestamp. Retain the existing integration checks for scoped loading, parity, query depth, operators, cycles, missing IDs and bulk cache refresh.

- **One missing group at a time.** Against the complete set of groups, omit each CANARIES member individually. Every omission must change the normalized payload in each format. Do the same for every PAST_CAP_CANARIES member. Those omissions must leave inline and referencesV1 unchanged, and each must affect referencesV2. Report the format, ID and fixture path on failure.
- **One saved edit at a time.** For every stored group, change its list to a unique probe value or its condition to a unique probe condition. Compare each format's payload to its unmodified baseline. For every format that changes, the actual refresh selection for that group must include the connection. A null selection means all connections. The unused list grp_huge and unused condition grp_unused_condition should select none when their edits affect no payload. Keep each edit isolated and restore the original data on failure.

The payload comparison must be independent of refresh selection. Preserve real database coverage of persisted edits, actual payload compilation and the production selection functions. Keep the heavy list, the deep chains and every named reference path.

## Results

Median summed case duration from three local runs on Node 24.11.1, compared with `ab9550a34f`. The combined row uses the median of the paired run totals. These measurements include all cases in both files and exclude startup, collection and suite hooks. They do not estimate CI wall time.

| Test file            |  Before |   After | Reduction |
| -------------------- | ------: | ------: | --------: |
| Condition warnings   | 3.901 s | 2.491 s |     36.1% |
| Saved-group payloads | 3.628 s | 0.757 s |     79.1% |
| Combined             | 7.529 s | 3.248 s |     56.9% |

The original files had 131 passing cases and four conditional skips. The replacements had 112 passing cases on every run. One test per attribute family now checks soundness and the applicable completeness rules together. The saved-group omission tests check all formats together. No combinations were sampled.

- Tracing the warning function showed identical sets of 110,952 ordered inputs. Caching SDK results by the full serialized condition preserved detection of a serializer that dropped a repeated third row. A faster alternative that intersected individual row results missed that regression.
- A focused list case caught an injected error missed by the original file. For the string list of choices `1, 5, 10` with a lower bound of `5`, only `1` is impossible under both numeric and text comparisons.
- The saved-group tests compiled all 192 omissions and checked all 66 stored edits. They load unchanged inputs once per test and verify the baseline against the normal payload builder. Using all groups for the independent comparison also exercises both unused groups in each format. The edit test now requires zero refresh keys for those groups, including environments outside the fixture.
- Local mutation checks also covered false and missing warnings, a missing group silently restored, a depth cutoff error, a missed ramp refresh and unnecessary refreshes. The checks used temporary source copies or Jest transforms. Production code was unchanged.

Run these commands three times per revision. Save each JSON report separately and sum the durations in `testResults[].assertionResults[]` for each run.

```sh
pnpm --dir packages/front-end test --maxWorkers=1 --reporter=json test/conditionWarnings.test.ts --outputFile=/tmp/conditions.json
pnpm --dir packages/back-end test --runInBand --json --runTestsByPath test/payloadSavedGroupScope.test.ts --outputFile=/tmp/groups.json
```
