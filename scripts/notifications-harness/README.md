# Notifications harness

End-to-end checks for review requests and event-driven notifications. It runs against the dev servers that are already running and checks Mongo through `docker exec`. It needs Python 3 and nothing else.

```bash
python3 scripts/notifications-harness/harness.py                      # every scenario
python3 scripts/notifications-harness/harness.py --only mention,muted # some of them
python3 scripts/notifications-harness/harness.py --keep               # keep what it created
python3 scripts/notifications-harness/harness.py --list               # scenario names
python3 scripts/notifications-harness/harness.py -v                   # log each request and check
```

The run exits non-zero if any scenario fails, and prints a PASS/FAIL table at the end. A failed check prints its evidence (DB rows, events or the API response).

## What it needs

- The back-end on `http://localhost:3117` with the `approvals-and-notifications-v3` flag on.
- The Mongo container `gb-repro-mongo`, db `growthbook_notif_smoke`.
- The smoke org: alice (author), plus bob, carol and dave (reviewers), password `Password123!`. Bob and Carol are in the "Reviewers" team.
- The smoke `state.json`, which holds the org, the team and the PAT used for REST publish.

To point it somewhere else, set any of these: `GB_API`, `GB_MONGO_CONTAINER`, `GB_MONGO_URI`, `GB_SMOKE_STATE`, `GB_PASSWORD`, `HARNESS_TIMEOUT` (seconds, default 60).

## What a run does

- Creates a Feature Flag `harness-<timestamp>`. Each feature scenario works on its own draft of that flag.
- Creates a saved group for each `generic_*` scenario, and works on a revision of it.
- Waits on Agenda instead of sleeping. A step counts as done once its event is in `events` and that event's `eventCreated` job has `lastFinishedAt`.
- Gets badges with the 30s cache dropped. Reading a notification invalidates the cache, so the harness reads one the user has already read.
- At the end, archives and deletes the flag and the saved groups, and deletes their notification rows and the test webhook. Events are left in place. `--keep` skips all of this.
- The `settings` and `muted` scenarios change Bob's and Dave's notification settings, then put the originals back.
- `read_state` marks all of Carol's notifications as read.
