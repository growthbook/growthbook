# SDK plugin behavior inventory

This batch covers the tracking plugin suite (20 cases) and the URL-change case in auto-attributes. Preserve the other ten auto-attributes cases. Use the real GrowthBook APIs and browser events. Intercept external delivery only.

The exact 100 ms boundary, checking both in-flight bodies, and stable identity across navigation strengthen the original assertions.

## Browser tracking

- Two custom events 50 ms apart arrive together in order on the initial 100 ms deadline. No earlier request. Check the default US East ingest URL with the client key, POST, omitted credentials, keepalive, JSON accept header and plain-text content type. Decode the JSON array and check both complete payloads. Snapshot each event's own page ID even if it changes between calls. Map user_id, device_id (falling back to id), session_id and page_id at top level, preserve URL, JS language and empty SDK version, put other attributes in context_json and default absent properties to {}.
- While one fetch is still pending, an event after its batch was dispatched must reach a separate request exactly once. Verify both bodies as well as calls. Exercise the configurable queue interval.
- With delivery disabled and debug enabled, log "Logging event to GrowthBook" and the complete payload immediately. Include custom properties, URL, id as device ID, extra context, and nulls for missing user, session and page IDs. No network after the deadline.
- Deduplicate feature evaluations and experiment views separately by event kind and properties. For each kind, two identical entries and one with different properties yield the two distinct entries in order. Repeats across flushes cause no extra request even after URL or unrelated browser attributes change. With an explicit dedupe attribute, changing it admits a new event, changing another attribute does not, and restoring the original key remains a duplicate.
- Preserve repeated events named "custom" with and without properties (two identical copies of each).
- Deliver strings and objects queued on window.gbEvents before plugin initialization in order, including object properties. Deliver later pushes too. A second instance using the same plugin must receive no replay, then handle subsequent pushes under its own client key, including a previously used event name.

## Delivery and lifecycle

- Fetch uses keepalive for a small batch, sets keepalive to false for 70,000 ASCII characters and also for 25,000 three-byte characters. The quota is measured in bytes.
- Without beacon, pagehide immediately sends the first batch. The next event still flushes on its regular timer. Destroy removes both pagehide and visibilitychange handlers.
- With a working beacon, pagehide sends exactly once before the deadline. Inspect the actual endpoint and Blob contents. The later timer sends nothing and fetch stays idle. Hidden visibility also triggers immediate beacon delivery.
- A rejected beacon falls back to one keepalive fetch. Explicit fetch mode bypasses even an available beacon on unload. Explicit beacon mode uses beacon on a regular timed flush with no fetch.

## Multi-user tracking

- Disabling feature usage on GrowthBookClient suppresses automatic feature events before the event filter. The filter sees exactly the experiment exposure and custom event, sent in that order.
- When deduplicating by id, a client event with an explicit user context and a scoped instance event for a second ID each send once. Repeating either across flushes sends nothing.
- Real feature evaluations and inline experiments hashed by user_id produce the feature and exposure in order for each of two users with correct identity. Repeating the first user adds nothing.
- With only an arbitrary spaceId, different scopes produce distinct feature events with those context values in order. A new scope with a seen ID stays deduplicated.
- Two users with the same company_id produce two feature evaluations in user order but only one exposure when the experiment hashes company_id.

## Automatic URL attributes

- Start on a path with a query and change the browser URL to a different path without a query. Verify getUrl and the complete attribute set initially and after the automatic polling interval. Preserve the string identifier, unknown browser, desktop device, localhost host, empty page title, correct URL and path, and clear the query after navigation. No explicit refresh call.

## Third batch results

Starting at `ab9550a34f`, the two complete files went from 31 to 34 passing cases. The rewrite checks both event kinds separately for default and explicit deduplication. It exercises the byte quota both with the standard TextEncoder and with the fallback used by jsdom. The tests advance Jest's clock and run the real plugin callbacks.

Three local runs per version on Node 24.11.1 gave these medians. The runner interval includes Jest setup through the last suite's end. The summed durations exclude that overhead. Neither measures the effect on parallel CI.

| Measure                      | Original | Rewrite |
| ---------------------------- | -------: | ------: |
| Tracking cases               |  5.303 s | 0.118 s |
| Auto-attributes cases        |  0.621 s | 0.014 s |
| Sum of both files per run    |  5.932 s | 0.135 s |
| Jest start to last suite end |  6.736 s | 0.908 s |

### Regression checks

Both versions passed in unmodified temporary copies. The originals failed on 19 of 21 deliberate changes. The rewrite failed on all 21 with assertion failures. One original failure came from reading an absent request when event kinds collided. The rewrite compares the complete batches directly.

Two changes slipped through the old timing checks.

- Advancing the default queue flush from 100 ms to 60 ms still fit between the original observations at 50 ms and 125 ms. The replacement checks at 99 ms and 100 ms.
- Delaying URL polling from 500 ms to 550 ms still updated the page before the original 600 ms sleep ended. The replacement checks the URL at 499 ms and the full result at 500 ms.

Both versions failed on the other 19 changes.

- **Queue and transport** covered stalled requests, duplicate unload delivery, character counting in place of byte counting, incorrect beacon selection, lost beacon fallback and sending credentials.
- **Lifecycle and payloads** covered inverted visibility handling, a retained page listener, missing URL attribute refresh, lost device ID fallback, sending disabled events, ignoring the feature toggle, dropping a queued event and hardcoding the client key.
- **Deduplication** covered collapsing event kinds, ignoring explicit keys, deduplicating custom events, merging distinct scopes and duplicating company exposures.

### Reproduction

Run the following on each revision from the repository root. For each JSON file, sum the case durations and separately subtract the runner start time from the latest suite end time. Take the median of each series.

```sh
reports=$(mktemp -d)
for run in 1 2 3; do
  pnpm --dir packages/sdk-js test --runInBand --json --outputFile="$reports/$run.json" \
    --runTestsByPath test/plugins/growthbook-tracking.test.ts test/plugins/auto-attributes.test.ts
done
```
