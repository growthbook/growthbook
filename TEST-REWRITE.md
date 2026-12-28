# Slow test rewrite

This experiment targets 14 passing cases across eight files. The selection focuses on real waits, timeout simulation and repeated assertion overhead. It excludes suite startup costs and exhaustive condition sweeps that spend their time evaluating SDK rules.

## Behavior to preserve

### Confirmation polling · `packages/back-end/test/api/confirmations.test.ts`

Use a personal token's held production publish and the authenticated HTTP endpoint with a ten-second wait.

- **Decision during a poll.** Establish that the server has seen a pending hold. When its owner rejects it, the open request returns `rejected` in under five seconds of poll time, before the deadline.
- **Client disconnect.** Disconnect a real client while the hold is pending. Confirm the server stops reading the hold over the next three seconds of poll time, allowing at most one read already in flight. A request that never reached the waiting state would give a false pass.

### Task queue · `packages/front-end/test/services/async-queue.test.ts`

Start with four immutable tasks numbered one through four. Check the ordered attempts, completed and failed records, and each progress callback's ID and full result. Report progress exactly once per terminal outcome.

- **Success.** With default options, respect the 500 ms delay before each attempt. Await each asynchronous result and return all four echo payloads in order with no failures.
- **Explicit retry.** With two retries and a 100 ms delay, one always requests retry, three fails permanently, and two and four succeed. Attempts go 1, 2, 3, 4, 1, 1. Progress goes 2, 3, 4, 1. Retain the errors and distinct final statuses of three (`fail`) and one (`retry`).
- **Exception.** With three retries and a 100 ms delay, two throws every time. Run 1, 2, 3, 4, 2, 2, 2 and report successes 1, 3, 4 followed by two as a failure with the thrown message.

### Audit history · `packages/front-end/test/components/buildDiffRows.test.ts`

- **Diff timeout.** With two different multiline inputs, a one-millisecond budget that elapses during comparison returns null. With a null budget the same comparison completes, even as time passes.

### Feature cache · `packages/sdk-js/test/feature-repo.test.ts`

- **Hydration.** A missing feature starts at null. Initializing from a payload supplies its value without fetching. After the cache exceeds its 2,000 ms maximum age, refreshing obtains the API value with exactly one request. A later explicit payload overrides it without fetching again.

### Remote evaluation · `packages/sdk-js/test/remote-eval.test.ts`

- **Request dependencies.** With only uid in the cache key, expect one request on load and one each for a new uid, forced experiment variations and a changed URL as entries go stale. Changing an unrelated attribute while the uid request is pending adds no request. Forcing a feature is local. Without an attribute allowlist, changing an attribute triggers a fresh request. Observe this second client's own fetches directly.
- **Returned values.** Load once with foo and bar initially set to `initial`. Changing uid to 5 makes foo `ruleEvaluated` and leaves bar unchanged. A local override updates bar immediately. The experiment starts at `variationValue`, switches to `controlValue` via setForcedVariations, and returns to `variationValue` via forceVariation.

### Experiment tracking · `packages/sdk-js/test/experiments.test.ts`

- **Asynchronous tracking.** While callbacks are pending, run experiment A three times and B once as user 1, then B as user 2. Nothing has completed synchronously. On completion expect exactly A/1, B/1, B/2 in order, each with the experiment, its run result, the original user attributes and empty URL.

### Sticky assignments · `packages/sdk-js/test/sticky-buckets.test.ts`

Use the local storage service, USA targeting and a live server-sent feature update. Device d123 is the fallback identity and user 12345 is the primary identity.

- **Version change.** A device's first evaluation is fresh and the second uses the saved assignment. Moving from bucket version 0 to 1 makes the next evaluation fresh again.
- **Minimum version.** The device initially gets red. Raising both the current and minimum versions to 1 blocks the previous enrollment and returns control.
- **Disable stickiness.** Across separate clients, the device alone, both identities together and then the user alone all receive red. When the stream disables sticky bucketing the same user receives blue by hashing the primary identity.

### Permission intersection · `packages/shared/test/permissions/intersectUserPermissions.test.ts`

- **Exact intersection.** For each of 200 deterministic pairs (seed 42), a permission must be granted by the intersection exactly when both inputs grant it. Keep all 36,000 checks spanning five permissions, six project scopes and six environment selections, including absent and empty scopes, unlisted projects, legacy permissions and per-role grants. A mismatch should identify the pair and scopes.

## Results

The 14 cases became 15 tests. Remote evaluation now checks the client without an attribute allowlist separately, with its fetch mock still connected. The permission matrix uses the current project permission `editFeatureDrafts` in place of the retired `manageFeatures` name.

| Scope                        |   Before |   After |
| ---------------------------- | -------: | ------: |
| Selected cases               | 22.680 s | 0.097 s |
| All cases in the eight files | 32.890 s | 8.987 s |

Each value is the median of three local runs on Node 26.15.1. For each run, sum the individual test durations from Jest and Vitest across packages. These totals exclude runner startup and file collection. They do not predict CI wall time. All 159 original tests passed in each baseline run at `ab9550a34f`, and all 160 passed in each repeat.

To reproduce, run the following commands three times per revision. Save each report separately. For the selected cases, use the behaviors above to identify the corresponding assertions in each report.

```sh
pnpm --dir packages/back-end test --runInBand --json --outputFile=/tmp/confirmations.json --runTestsByPath test/api/confirmations.test.ts
pnpm --dir packages/front-end test --maxWorkers=1 --reporter=json --outputFile=/tmp/front-end.json test/services/async-queue.test.ts test/components/buildDiffRows.test.ts
pnpm --dir packages/sdk-js test --runInBand --json --outputFile=/tmp/sdk-js.json --runTestsByPath test/feature-repo.test.ts test/remote-eval.test.ts test/experiments.test.ts test/sticky-buckets.test.ts
pnpm --dir packages/shared test --runInBand --json --outputFile=/tmp/permissions.json --runTestsByPath test/permissions/intersectUserPermissions.test.ts
```

In temporary copies or Jest transforms, the replacements caught early poll responses, continued reads after a disconnect, missing queue delays, retries pushed to the front, ignored diff timeouts, skipped hydration, ignored remote attributes and variation changes, duplicate tracking, ignored sticky settings and excessive permission grants. The selected originals missed the missing default queue delay and the second remote client's missing request.
