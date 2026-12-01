#!/usr/bin/env python3
"""End-to-end harness for review requests and event-driven notifications.

Drives the running back-end over HTTP and checks Mongo through `docker exec`.
Stdlib only. See README.md next to this file.
"""

import argparse
import http.server
import json
import os
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("GB_API", "http://localhost:3117")
MONGO_CONTAINER = os.environ.get("GB_MONGO_CONTAINER", "gb-repro-mongo")
MONGO_URI = os.environ.get(
    "GB_MONGO_URI",
    "mongodb://root:password@localhost:27017/growthbook_notif_smoke?authSource=admin",
)
STATE_FILE = os.environ.get(
    "GB_SMOKE_STATE", "/Users/guy/.claude/jobs/4034e183/tmp/smoke/state.json"
)
PASSWORD = os.environ.get("GB_PASSWORD", "Password123!")
USERS = ["alice", "bob", "carol", "dave"]
NAMES = {
    "alice": "Alice Author",
    "bob": "Bob Reviewer",
    "carol": "Carol Reviewer",
    "dave": "Dave Reviewer",
}
TIMEOUT = float(os.environ.get("HARNESS_TIMEOUT", "60"))
VERBOSE = False


class Fail(Exception):
    pass


# --------------------------------------------------------------------------- io


def call(method, path, body=None, token=None, org=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if org:
        req.add_header("X-Organization", org)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            status, text = r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        status, text = e.code, e.read().decode()
    try:
        out = json.loads(text) if text else {}
    except ValueError:
        out = {"raw": text[:2000]}
    if VERBOSE:
        print(f"    {method} {path} -> {status}")
    return status, out


def mongo(js):
    r = subprocess.run(
        ["docker", "exec", MONGO_CONTAINER, "mongosh", "--quiet", MONGO_URI, "--eval", js],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if r.returncode != 0:
        raise Fail(f"mongosh failed: {r.stderr.strip()[:500]}")
    return r.stdout.strip()


def mq(expr):
    """Evaluate a mongosh expression and return it parsed from JSON."""
    out = mongo(f"print(JSON.stringify({expr}))")
    line = out.splitlines()[-1] if out else "null"
    return json.loads(line)


def j(o):
    return json.dumps(o)


def wait_until(fn, desc, timeout=TIMEOUT, interval=0.5):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(interval)
    raise Fail(f"timed out after {timeout:.0f}s waiting for {desc}; last={str(last)[:800]}")


# ---------------------------------------------------------------------- harness


def user_ref(uid):
    return {"type": "user", "userId": uid}


def team_ref(tid):
    return {"type": "team", "teamId": tid}


def ref_key(r):
    return f"user:{r['userId']}" if r.get("type") == "user" else f"team:{r.get('teamId')}"


def keys(refs):
    return sorted(ref_key(r) for r in refs or [])


class Scenario:
    def __init__(self, name):
        self.name = name
        self.checks = []
        self.failed = []

    def check(self, cond, msg, evidence=None):
        self.checks.append(msg)
        if cond:
            if VERBOSE:
                print(f"    ok   {msg}")
        else:
            self.failed.append((msg, evidence))
            print(f"    FAIL {msg}")
            if evidence is not None:
                print("         evidence:", json.dumps(evidence, default=str)[:3000])
        return cond


class Harness:
    def __init__(self):
        state = {}
        try:
            with open(STATE_FILE) as f:
                state = json.load(f)
        except FileNotFoundError:
            pass
        self.tokens, self.ids = {}, {}
        for u in USERS:
            st, o = call("POST", "/auth/login", {"email": f"{u}@example.com", "password": PASSWORD})
            if st != 200 or "token" not in o:
                raise Fail(f"login {u} failed: {st} {o}")
            self.tokens[u] = o["token"]
            st, me = call("GET", "/user", token=o["token"])
            self.ids[u] = me["userId"]
            if u == "alice":
                self.org = state.get("org") or me["organizations"][0]["id"]
        self.team = state.get("team") or mq(
            f'db.teams.findOne({{organization:"{self.org}",name:"Reviewers"}})?.id'
        )
        self.pat = state.get("pat")
        self.stamp = time.strftime("%Y%m%d%H%M%S")
        self.feature = f"harness-{self.stamp}"
        self.saved_groups = []
        self.webhooks = []
        self.counter = 0
        self.u = self.ids  # shorthand

    # -- http as a user
    def api(self, user, method, path, body=None, expect=200):
        st, o = call(method, path, body, token=self.tokens[user], org=self.org)
        if expect is not None and st != expect:
            raise Fail(f"{user} {method} {path} -> {st}: {json.dumps(o)[:800]} (body={json.dumps(body)[:400]})")
        return o

    def api_raw(self, user, method, path, body=None):
        return call(method, path, body, token=self.tokens[user], org=self.org)

    def rest(self, method, path, body=None, expect=200):
        if not self.pat:
            raise Fail("no PAT in state.json; set GB_SMOKE_STATE")
        st, o = call(method, "/api" + path, body, token=self.pat)
        if expect is not None and st != expect:
            raise Fail(f"REST {method} {path} -> {st}: {json.dumps(o)[:800]}")
        return o

    # -- setup / teardown
    def setup(self):
        self.api(
            "alice",
            "POST",
            "/feature",
            {
                "id": self.feature,
                "valueType": "boolean",
                "defaultValue": "false",
                "description": "notifications harness",
                "owner": "",
                "project": "",
                "tags": [],
                "environmentSettings": {},
            },
        )

    def cleanup(self):
        ids = [self.feature] + self.saved_groups
        for hook in self.webhooks:
            self.api_raw("alice", "DELETE", f"/event-webhooks/{hook}")
        for sg in self.saved_groups:
            for rid in mq(
                f'db.revisions.find({{"target.id":"{sg}",status:{{$nin:["merged","discarded","closed"]}}}}).toArray().map(r=>r.id)'
            ) or []:
                self.api_raw("alice", "POST", f"/revision/{rid}/close", {})
            mq(f'db.savedgroups.updateOne({{organization:"{self.org}",id:"{sg}"}},{{$set:{{archived:true}}}}).modifiedCount')
            st, o = self.api_raw("alice", "DELETE", f"/saved-groups/{sg}")
            if st != 200:
                print(f"  cleanup: delete saved group {sg} -> {st} {str(o)[:200]}")
        # Deleting needs an archived feature; archiving goes through review, so flip it directly.
        mq(f'db.features.updateOne({{organization:"{self.org}",id:"{self.feature}"}},{{$set:{{archived:true}}}}).modifiedCount')
        st, o = self.api_raw("alice", "DELETE", f"/feature/{self.feature}")
        if st != 200:
            print(f"  cleanup: delete feature -> {st} {str(o)[:200]}")
        n = mq(f'db.notifications.deleteMany({{organization:"{self.org}","entity.id":{{$in:{j(ids)}}}}}).deletedCount')
        print(f"  cleanup: removed feature {self.feature}, {len(self.saved_groups)} saved group(s), {n} notification row(s)")

    # -- drafts
    def feature_draft(self, label):
        title = f"{label} {self.stamp}"
        o = self.api("alice", "POST", f"/feature/{self.feature}/draft", {"title": title})
        v = o["draftVersion"]
        live = self.api("alice", "GET", f"/feature/{self.feature}")["feature"]["defaultValue"]
        self.api(
            "alice",
            "POST",
            f"/feature/{self.feature}/{v}/defaultvalue",
            {"defaultValue": "false" if live == "true" else "true"},
        )
        return FeatureDraft(self, v, title)

    def generic_draft(self, label):
        self.counter += 1
        name = f"harness-{self.stamp}-{label}"
        sg = self.api(
            "alice",
            "POST",
            "/saved-groups",
            {"groupName": name, "owner": "", "type": "list", "attributeKey": "id", "values": ["a", "b"]},
        )["savedGroup"]["id"]
        self.saved_groups.append(sg)
        rev = self.api(
            "alice",
            "POST",
            "/revision",
            {
                "target": {
                    "type": "saved-group",
                    "id": sg,
                    "proposedChanges": [{"op": "replace", "path": "/values", "value": ["a", "b", f"h-{self.counter}"]}],
                }
            },
        )["revision"]
        return GenericDraft(self, sg, rev["id"], name)

    # -- reads
    def bell(self, user):
        return self.api(user, "GET", "/notifications?limit=30")["notifications"]

    def badge(self, user):
        return self.api(user, "GET", "/notifications/badge")["count"]

    def my_recipients(self, user):
        uid = self.ids[user]
        teams = mq(f'db.organizations.findOne({{id:"{self.org}"}}).members.find(m=>m.id==="{uid}")?.teams || []')
        return [user_ref(uid)] + [team_ref(t) for t in teams]

    def settle_open_asks(self, user):
        """Let lazy settling from bell reads land: wait until the user's open asks stop changing."""
        q = {"organization": self.org, "recipient": {"$in": self.my_recipients(user)}, "open": True}
        prev = [None]

        def stable():
            n = mq(f"db.notifications.countDocuments({j(q)})")
            same = n == prev[0]
            prev[0] = n
            return same

        wait_until(stable, f"{user}'s open rows to settle", interval=1)

    def visible_open_asks(self, user):
        """The open asks the badge should count, from the DB: my rows and my teams' rows,
        minus team rows I caused and team rows my own open ask on the same thing covers."""
        uid = self.ids[user]
        q = {
            "organization": self.org,
            "recipient": {"$in": self.my_recipients(user)},
            "open": True,
            "type": {"$in": ["reviews.requested", "mentions.created"]},
        }
        rows = mq(f"db.notifications.find({j(q)},{{_id:0,id:1,type:1,recipient:1,entity:1,commentId:1,eventId:1}}).sort({{dateCreated:-1}}).limit(100).toArray()")
        team_events = list({r["eventId"] for r in rows if r["recipient"]["type"] == "team"})
        actors = {e["id"]: (e.get("data") or {}).get("user", {}).get("id") for e in mq(
            f"db.events.find({{id:{{$in:{j(team_events)}}}}},{{_id:0,id:1,'data.user.id':1}}).toArray()")}
        fold = lambda r: (r["type"], j(r["entity"]), r.get("commentId"))
        mine = {fold(r) for r in rows if r["recipient"]["type"] == "user"}
        return sorted(
            r["id"] for r in rows
            if r["recipient"]["type"] == "user" or (actors.get(r["eventId"]) != uid and fold(r) not in mine)
        )

    def badge_vs_db(self, user, row_id, tries=6):
        """Fresh badge next to the DB's answer. Other writers can move the DB between the two
        reads, so retry until the DB is the same on both sides of the badge read."""
        for _ in range(tries):
            before = self.visible_open_asks(user)
            badge = self.fresh_badge(user, row_id)
            after = self.visible_open_asks(user)
            if before == after:
                return badge, len(after), after
            time.sleep(1)
        return badge, len(after), after

    def fresh_badge(self, user, row_id=None):
        """The badge with its 30s cache dropped: reading a row invalidates it, and reading
        a row the user has already read changes nothing."""
        if row_id is None:
            row_id = mq(
                f'db.notifications.findOne({{organization:"{self.org}",readBy:"{self.ids[user]}",'
                f'recipient:{j(user_ref(self.ids[user]))}}})?.id'
            )
        if row_id:
            self.api(user, "POST", f"/notifications/{row_id}/read")
            return self.badge(user)
        # Nothing to read: every notification write already clears the org's badge cache.
        return self.badge(user)

    def inbox(self, user):
        return self.api(user, "GET", "/reviews/inbox")["items"]

    def settings(self, user):
        o = self.api(user, "GET", "/notifications/settings")
        return {k: o[k] for k in ["typeChannels", "muted", "teamAsks", "channelsEnabled"]}

    def put_settings(self, user, body, expect=200):
        st, o = self.api_raw(user, "PUT", "/notifications/settings", body)
        if expect is not None and st != expect:
            raise Fail(f"PUT settings as {user} -> {st} {o}")
        return st, o

    def send_jobs(self, event_id, user=None):
        q = {"name": "notificationSend", "data.eventId": event_id}
        if user:
            q["data.userId"] = self.ids[user]
        return mq(f"db.agendaJobs.find({j(q)},{{_id:0,data:1}}).toArray().map(x=>x.data)")

    def wait_job_done(self, event_id, desc=None):
        def done():
            jobs = mq(
                f'db.agendaJobs.find({{name:"eventCreated","data.eventId":"{event_id}"}},{{lastFinishedAt:1,failedAt:1,failReason:1}}).toArray()'
            )
            return jobs and all(x.get("lastFinishedAt") for x in jobs) and jobs

        return wait_until(done, desc or f"eventCreated job for {event_id}")


class Draft:
    engine = None

    def __init__(self, h):
        self.h = h

    # filters
    def entity_q(self):
        raise NotImplementedError

    def event_q(self, verb):
        raise NotImplementedError

    def events(self, verb):
        return mq(
            f"db.events.find({j(self.event_q(verb))},{{_id:0,id:1,event:1,dateCreated:1,'data.data.object':1,'data.user':1}}).sort({{dateCreated:1,_id:1}}).toArray()"
        )

    def processed(self, verb, n=1):
        """Wait until n events of this verb exist and every eventCreated job for them finished."""
        evs = wait_until(lambda: (lambda e: e if len(e) >= n else None)(self.events(verb)), f"{n} {verb} event(s) on {self}")
        for e in evs:
            self.h.wait_job_done(e["id"], f"{verb} event {e['id']} to be handled")
        return evs

    def rows(self, extra=None):
        q = {"organization": self.h.org, **self.entity_q(), **(extra or {})}
        return mq(
            f"db.notifications.find({j(q)},{{_id:0,id:1,type:1,recipient:1,entity:1,commentId:1,eventId:1,editEventId:1,open:1,readBy:1,resolvedAt:1,dateCreated:1,dateUpdated:1}}).sort({{dateCreated:1}}).toArray()"
        )

    def bell_rows(self, user):
        return [n for n in self.h.bell(user) if self.matches(n["target"])]

    def inbox_item(self, user):
        return next((i for i in self.h.inbox(user) if self.matches(i["target"])), None)

    def review(self, user="alice"):
        return self.h.api(user, "GET", f"/reviews/{self.engine}/{self.ref}")["review"]

    def patch_reviewers(self, body):
        return self.h.api("alice", "PATCH", f"/reviews/{self.engine}/{self.ref}/reviewers", body)


class FeatureDraft(Draft):
    engine = "feature"

    def __init__(self, h, version, title):
        super().__init__(h)
        self.v = version
        self.title = title
        self.ref = f"{h.feature}:{version}"
        self.name = h.feature

    def __str__(self):
        return f"feature {self.ref}"

    def entity_q(self):
        return {"entity.type": "feature", "entity.id": self.h.feature, "entity.version": self.v}

    def event_q(self, verb):
        return {
            "organizationId": self.h.org,
            "objectId": self.h.feature,
            "event": f"feature.revision.{verb}",
            "data.data.object.version": self.v,
        }

    def matches(self, t):
        return t.get("type") == "feature" and t.get("id") == self.h.feature and t.get("version") == self.v

    def request(self, reviewers, comment="Please review"):
        p = f"/feature/{self.h.feature}/{self.v}/request"
        return self.h.api("alice", "POST", p, {"comment": comment, "reviewers": reviewers})

    def approve(self, user, comment="lgtm"):
        p = f"/feature/{self.h.feature}/{self.v}/submit-review"
        return self.h.api(user, "POST", p, {"comment": comment, "review": "Approved"})

    def retract(self, user):
        return self.h.api(user, "POST", f"/feature/{self.h.feature}/{self.v}/undo-review", {})

    def comment(self, user, text):
        p = f"/feature/{self.h.feature}/{self.v}/submit-review"
        return self.h.api(user, "POST", p, {"comment": text, "review": "Comment"})

    def edit_comment(self, user, cid, text):
        return self.h.api(user, "PUT", f"/feature/{self.h.feature}/{self.v}/log/{cid}", {"comment": text})

    def delete_comment(self, user, cid):
        return self.h.api(user, "DELETE", f"/feature/{self.h.feature}/{self.v}/log/{cid}")

    def publish(self):
        return self.h.rest("POST", f"/v2/features/{self.h.feature}/revisions/{self.v}/publish", {"bypassApproval": True})


class GenericDraft(Draft):
    engine = "generic"

    def __init__(self, h, sg, rid, name):
        super().__init__(h)
        self.sg = sg
        self.rid = rid
        self.ref = rid
        self.name = name
        self.title = None

    def __str__(self):
        return f"saved group {self.sg} revision {self.rid}"

    def entity_q(self):
        return {"entity.type": "saved-group", "entity.id": self.sg, "entity.revisionId": self.rid}

    def event_q(self, verb):
        return {
            "organizationId": self.h.org,
            "event": f"savedGroup.revision.{verb}",
            "data.data.object.id": self.rid,
        }

    def matches(self, t):
        return t.get("type") == "saved-group" and t.get("id") == self.sg and t.get("revisionId") == self.rid

    def request(self, reviewers, comment=None):
        return self.h.api("alice", "POST", f"/revision/{self.rid}/submit", {"reviewers": reviewers})

    def approve(self, user, comment="lgtm"):
        return self.h.api(user, "POST", f"/revision/{self.rid}/review", {"decision": "approve", "comment": comment})

    def comment(self, user, text):
        return self.h.api(user, "POST", f"/revision/{self.rid}/review", {"decision": "comment", "comment": text})

    def edit_comment(self, user, cid, text):
        return self.h.api(user, "PUT", f"/revision/{self.rid}/comment/{cid}", {"comment": text})

    def delete_comment(self, user, cid):
        return self.h.api(user, "DELETE", f"/revision/{self.rid}/comment/{cid}")

    def publish(self):
        return self.h.api("alice", "POST", f"/revision/{self.rid}/merge", {})


def obj(event):
    return (event.get("data") or {}).get("data", {}).get("object", {})


def by_recipient(rows, key):
    return [r for r in rows if ref_key(r["recipient"]) == key]


def mention(name, uid):
    return f"[@{name}](mention:user/{uid})"


# -------------------------------------------------------------------- scenarios


def sc_request(h, s, d):
    bob, carol, team = h.u["bob"], h.u["carol"], h.team
    for u in ["bob", "carol"]:
        h.bell(u)  # a bell read settles stale rows lazily; let that land before the baseline
        h.settle_open_asks(u)
    badge_before = {u: h.fresh_badge(u) for u in ["bob", "carol"]}
    d.request([user_ref(bob), team_ref(team)], "Ready for a look")
    evs = d.processed("reviewRequested")
    s.check(len(evs) == 1, "exactly one reviewRequested event", [e["id"] for e in evs])
    ev = evs[0]
    s.check(
        keys(obj(ev).get("requestedReviewers")) == keys([user_ref(bob), team_ref(team)]),
        "event stores requestedReviewers [bob, team]",
        obj(ev).get("requestedReviewers"),
    )
    rows = d.rows({"type": "reviews.requested"})
    s.check(len(rows) == 2, "two reviews.requested rows", rows)
    s.check(keys(r["recipient"] for r in rows) == keys([user_ref(bob), team_ref(team)]), "rows are for bob and the team", rows)
    s.check(all(r["open"] and r["eventId"] == ev["id"] and r["commentId"] is None and r["readBy"] == [] for r in rows),
            "rows open, unread, point at the event, no commentId", rows)

    bb = [n for n in d.bell_rows("bob") if n["type"] == "reviews.requested"]
    want = f"Alice Author asked you to review {d.name}" + (f" ({d.title})" if d.title else "")
    s.check(any(n["recipient"]["type"] == "user" and n["title"].startswith(want) and n["unread"] and n["open"] for n in bb),
            f"bob's bell: '{want}' (unread, open)", bb)
    cb = [n for n in d.bell_rows("carol") if n["type"] == "reviews.requested"]
    s.check(any(n["recipient"] == team_ref(team) and "asked Reviewers to review" in n["title"] and n["unread"] for n in cb),
            "carol's bell shows the team row", cb)

    # Reading the new row drops the cached badge; a read never lowers the count.
    for u, rec in [("bob", user_ref(bob)), ("carol", team_ref(team))]:
        row = next(r for r in rows if r["recipient"] == rec)
        h.settle_open_asks(u)
        after, expected, visible = h.badge_vs_db(u, row["id"])
        s.check(after == expected, f"{u}'s badge matches the open asks they can see ({after} == {expected})",
                {"badge": after, "expected": expected, "visible": visible})
        s.check(row["id"] in visible, f"{u}'s badge counts the new ask", visible)
        s.check(after >= badge_before[u] + 1 or after == expected, f"{u}'s badge went up ({badge_before[u]} -> {after})", None)

    for u, lane in [("bob", "need"), ("carol", "need"), ("alice", "waiting")]:
        item = d.inbox_item(u)
        s.check(item is not None and item["lane"] == lane, f"{u}'s inbox has the draft in '{lane}'", item)
    view = d.review()
    rv = {ref_key(r): r for r in view["reviewers"]}
    s.check(f"user:{bob}" in rv and rv[f"user:{bob}"]["state"] == "awaiting", "review view: bob awaiting", view["reviewers"])
    s.check(f"team:{team}" in rv and rv[f"team:{team}"]["state"] == "awaiting", "review view: team awaiting", view["reviewers"])


def sc_reviewers_changed(h, s, d):
    bob, dave, team = h.u["bob"], h.u["dave"], h.team
    d.request([user_ref(bob), team_ref(team)])
    d.processed("reviewRequested")
    d.approve("bob", "lgtm")
    d.processed("approved")
    d.patch_reviewers({"add": [user_ref(dave)], "reRequest": [user_ref(bob)], "remove": [team_ref(team)], "allowNonApprovers": True})
    evs = d.processed("reviewersChanged")
    s.check(len(evs) == 1, "exactly ONE reviewersChanged event for the patch", [e["id"] for e in evs])
    ev, o = evs[0], obj(evs[0])
    s.check(keys(o.get("added")) == keys([user_ref(dave)]), "event.added == [dave]", o.get("added"))
    s.check(keys(o.get("reRequested")) == keys([user_ref(bob)]), "event.reRequested == [bob]", o.get("reRequested"))
    s.check(keys(o.get("removed")) == keys([team_ref(team)]), "event.removed == [team]", o.get("removed"))
    s.check(keys(o.get("requestedReviewers")) == keys([user_ref(bob), user_ref(dave)]),
            "event.requestedReviewers is now [bob, dave]", o.get("requestedReviewers"))

    rows = d.rows({"type": "reviews.requested"})
    for u in ["dave", "bob"]:
        mine = by_recipient(rows, f"user:{h.u[u]}")
        opened = [r for r in mine if r["open"]]
        s.check(len(opened) == 1 and opened[0]["eventId"] == ev["id"], f"{u} has one open ask pointing at reviewersChanged", mine)
    tr = by_recipient(rows, f"team:{team}")
    s.check(len(tr) == 1 and tr[0]["open"] is False, "team ask still exists, closed (not deleted)", tr)

    bb = [n for n in d.bell_rows("bob") if n["type"] == "reviews.requested" and n["open"]]
    s.check(any((n.get("sentence") or {}).get("suffix") == "again" and n["title"].endswith(" again") for n in bb),
            "bob's bell says 'again'", bb)
    db_ = [n for n in d.bell_rows("dave") if n["type"] == "reviews.requested" and n["open"]]
    s.check(any("asked you to review" in n["title"] and not n["title"].endswith(" again") for n in db_), "dave's bell has the ask (not 'again')", db_)
    for u, lane in [("bob", "again"), ("dave", "need")]:
        item = d.inbox_item(u)
        s.check(item is not None and item["lane"] == lane, f"{u}'s inbox lane '{lane}'", item)
    rv = {ref_key(r): r for r in d.review()["reviewers"]}
    s.check(f"team:{team}" not in rv, "review view: team removed", list(rv))
    s.check(rv.get(f"user:{bob}", {}).get("state") == "awaiting" and rv.get(f"user:{bob}", {}).get("previousState") == "approved",
            "review view: bob awaiting, previously approved", rv.get(f"user:{bob}"))
    s.check(rv.get(f"user:{dave}", {}).get("state") == "awaiting", "review view: dave awaiting", rv.get(f"user:{dave}"))


def sc_verdict_folds(h, s, d):
    alice = h.u["alice"]
    d.request([user_ref(h.u["bob"]), user_ref(h.u["carol"])])
    d.processed("reviewRequested")
    d.approve("bob", "first approval")
    d.processed("approved", 1)
    d.approve("carol", "second approval")
    evs = d.processed("approved", 2)
    rows = by_recipient(d.rows({"type": "reviews.verdict"}), f"user:{alice}")
    opened = [r for r in rows if r["open"]]
    s.check(len(rows) == 1 and len(opened) == 1, "author has ONE open verdict row", rows)
    s.check(bool(opened) and opened[0]["eventId"] == evs[-1]["id"], "verdict row points at the newest approved event",
            {"rows": rows, "events": [e["id"] for e in evs]})
    ab = [n for n in d.bell_rows("alice") if n["type"] == "reviews.verdict"]
    s.check(len(ab) == 1 and ab[0]["title"].startswith("Carol Reviewer approved") and ab[0]["detail"] == "second approval",
            "alice's bell: one verdict, Carol's, with her note", ab)


def _comment_with_mention(h, d):
    d.request([user_ref(h.u["bob"])])
    d.processed("reviewRequested")
    text = f"cc {mention('Dave', h.u['dave'])} please look"
    d.comment("carol", text)
    ev = d.processed("commented")[-1]
    return ev, obj(ev).get("commentId"), text


def sc_mention(h, s, d):
    dave, alice = h.u["dave"], h.u["alice"]
    ev, cid, _ = _comment_with_mention(h, d)
    o = obj(ev)
    s.check(bool(cid), "commented event carries commentId", o.get("commentId"))
    s.check(o.get("mentionedUserIds") == [dave], "commented event lists mentionedUserIds [dave]", o.get("mentionedUserIds"))
    rows = d.rows({"commentId": cid})
    m = [r for r in rows if r["type"] == "mentions.created"]
    s.check(len(m) == 1 and m[0]["recipient"] == user_ref(dave) and m[0]["open"] and m[0]["eventId"] == ev["id"],
            "one open mention row for dave on the comment", rows)
    c = [r for r in rows if r["type"] == "reviews.commented"]
    s.check(any(r["recipient"] == user_ref(alice) and r["eventId"] == ev["id"] for r in c), "comment row goes to the author", rows)
    s.check(not any(r["recipient"] == user_ref(dave) for r in c), "dave gets no separate comment row", c)
    db_ = [n for n in d.bell_rows("dave") if n["type"] == "mentions.created"]
    s.check(any(n["reason"] == "mention" and "mentioned you on" in n["title"] and "@Dave" in (n["detail"] or "") for n in db_),
            "dave's bell: mention with the comment text", db_)


def sc_edit_adds_mention(h, s, d):
    bob, dave, alice = h.u["bob"], h.u["dave"], h.u["alice"]
    ev0, cid, text = _comment_with_mention(h, d)
    d.processed("commented")
    new_text = f"cc {mention('Dave', dave)} and {mention('Bob', bob)} edited"
    d.edit_comment("carol", cid, new_text)
    evs = d.processed("commentEdited")
    s.check(len(evs) == 1, "one commentEdited event", [e["id"] for e in evs])
    ev, o = evs[0], obj(evs[0])
    s.check(o.get("commentId") == cid, "commentEdited carries the commentId", o.get("commentId"))
    s.check(sorted(o.get("mentionedUserIds") or []) == sorted([dave, bob]), "commentEdited lists both mentions", o.get("mentionedUserIds"))
    s.check(o.get("previousComment") == text, "commentEdited carries previousComment", o.get("previousComment"))
    rows = d.rows({"commentId": cid, "type": "mentions.created"})
    rb, rd = by_recipient(rows, f"user:{bob}"), by_recipient(rows, f"user:{dave}")
    s.check(len(rb) == 1 and rb[0]["open"] and rb[0]["eventId"] == ev["id"], "new mention row for bob, from the edit", rows)
    s.check(len(rd) == 1 and rd[0].get("editEventId") == ev["id"], "dave keeps one row, now showing the edit", rows)
    s.check(len(rows) == 2, "no mention rows for anyone else", rows)
    ca = by_recipient(d.rows({"commentId": cid, "type": "reviews.commented"}), f"user:{alice}")
    s.check(len(ca) == 1 and ca[0].get("editEventId") == ev["id"], "author's comment row shows the edit", ca)
    bb = [n for n in d.bell_rows("bob") if n["type"] == "mentions.created"]
    s.check(any("and @Bob edited" in (n["detail"] or "") for n in bb), "bob's bell detail shows the edited text", bb)


def sc_comment_delete(h, s, d):
    ev, cid, _ = _comment_with_mention(h, d)
    before = d.rows({"commentId": cid})
    s.check(len(before) >= 2, "comment has rows before delete (mention + comment)", before)
    d.delete_comment("carol", cid)
    evs = d.processed("commentDeleted")
    s.check(len(evs) == 1 and obj(evs[0]).get("commentId") == cid, "one commentDeleted event with the commentId",
            [(e["id"], obj(e).get("commentId")) for e in evs])
    after = d.rows({"commentId": cid})
    s.check(after == [], "every row with that commentId removed", after)
    gone = {r["id"] for r in before}
    left = [n for n in d.bell_rows("dave") if n["id"] in gone]
    s.check(left == [], "dave's bell no longer shows the mention", left)


def sc_publish_closes(h, s, d):
    bob, dave, alice = h.u["bob"], h.u["dave"], h.u["alice"]
    d.request([user_ref(bob), user_ref(dave)])
    d.processed("reviewRequested")
    d.approve("bob", "ship it")
    d.processed("approved")
    d.comment("carol", f"cc {mention('Dave', dave)}")
    d.processed("commented")
    types = ["reviews.requested", "mentions.created", "reviews.verdict"]
    opened = d.rows({"type": {"$in": types}, "open": True})
    have = {(r["type"], ref_key(r["recipient"])) for r in opened}
    s.check({("reviews.requested", f"user:{dave}"), ("mentions.created", f"user:{dave}"), ("reviews.verdict", f"user:{alice}")} <= have,
            "before publish: dave's ask, dave's mention and alice's verdict are open", opened)
    d.publish()
    d.processed("published")
    left = d.rows({"type": {"$in": types}, "open": True})
    s.check(left == [], "after publish: no open ask, mention or verdict on the draft", left)
    closed = d.rows({"type": {"$in": types}})
    s.check(all(r["resolvedAt"] for r in closed), "every one has resolvedAt", closed)


def sc_retraction_reopens(h, s, d):
    bob = h.u["bob"]
    d.request([user_ref(bob)])
    d.processed("reviewRequested")
    d.approve("bob")
    d.processed("approved")
    ask = by_recipient(d.rows({"type": "reviews.requested"}), f"user:{bob}")
    s.check(len(ask) == 1 and not ask[0]["open"], "bob's ask closes when he approves", ask)
    d.retract("bob")
    d.processed("reviewRetracted")
    ask = by_recipient(d.rows({"type": "reviews.requested"}), f"user:{bob}")
    s.check(len(ask) == 1 and ask[0]["open"], "bob's ask opens again when he withdraws his approval", ask)
    bb = [n for n in d.bell_rows("bob") if n["type"] == "reviews.requested"]
    s.check(any(n["open"] for n in bb), "bob's bell shows the ask open", bb)
    h.settle_open_asks("bob")
    badge, expected, visible = h.badge_vs_db("bob", ask[0]["id"] if ask else None)
    s.check(bool(ask) and ask[0]["id"] in visible and badge == expected,
            f"bob's badge counts the reopened ask ({badge} == {expected})",
            {"badge": badge, "expected": expected, "visible": visible})


def sc_read_state(h, s, d):
    bob, carol, team = h.u["bob"], h.u["carol"], h.team
    d.request([team_ref(team)])
    d.processed("reviewRequested")
    rows = by_recipient(d.rows({"type": "reviews.requested"}), f"team:{team}")
    s.check(len(rows) == 1, "one team row", rows)
    if not rows:
        return
    rid = rows[0]["id"]
    h.api("bob", "POST", f"/notifications/{rid}/read")
    row = d.rows({"id": rid})[0]
    s.check(row["readBy"] == [bob], "DB readBy == [bob]", row)
    s.check(row["open"] is True, "team ask stays open after a read", row)
    cb = [n for n in d.bell_rows("carol") if n["id"] == rid]
    s.check(len(cb) == 1 and cb[0]["unread"] is True, "still unread for carol", cb)
    bb = [n for n in d.bell_rows("bob") if n["id"] == rid]
    s.check(len(bb) == 1 and bb[0]["unread"] is False, "read for bob", bb)
    h.api("carol", "POST", "/notifications/read-all")
    row = d.rows({"id": rid})[0]
    s.check(sorted(row["readBy"]) == sorted([bob, carol]), "after carol's mark-all-read readBy == [bob, carol]", row)
    cb = [n for n in d.bell_rows("carol") if n["id"] == rid]
    s.check(len(cb) == 1 and cb[0]["unread"] is False, "read for carol after mark-all-read", cb)
    s.check(row["open"] is True, "ask still open after mark-all-read", row)


def sc_idempotent(h, s, d):
    d.request([user_ref(h.u["bob"]), team_ref(h.team)])
    ev = d.processed("reviewRequested")[0]
    before_rows = d.rows()
    before_jobs = h.send_jobs(ev["id"])
    s.check(len(before_rows) >= 2, "rows exist before the replay", before_rows)
    oid = mq(
        f'db.agendaJobs.insertOne({{name:"eventCreated",data:{{eventId:"{ev["id"]}",deliver:false}},type:"normal",priority:0,'
        f'nextRunAt:new Date(),lastModifiedBy:null,lockedAt:null,shouldSaveResult:false}}).insertedId.toString()'
    )
    wait_until(lambda: mq(f'db.agendaJobs.findOne({{_id:ObjectId("{oid}")}})?.lastFinishedAt'), "the replayed eventCreated job to finish")
    replay = mq(f'db.agendaJobs.findOne({{_id:ObjectId("{oid}")}},{{_id:0,failReason:1,failCount:1}})')
    s.check(not (replay or {}).get("failReason"), "replayed job did not fail", replay)
    mq(f'db.agendaJobs.deleteOne({{_id:ObjectId("{oid}")}}).deletedCount')
    after_rows = d.rows()
    after_jobs = h.send_jobs(ev["id"])
    strip = lambda rs: sorted((r["id"], r["type"], ref_key(r["recipient"]), r["eventId"], r["open"], r["dateUpdated"]) for r in rs)
    s.check(strip(after_rows) == strip(before_rows), "no new, folded or changed rows after the replay", {"before": before_rows, "after": after_rows})
    jk = lambda js: sorted((x["rowId"], x["userId"], x["channel"]) for x in js)
    s.check(jk(after_jobs) == jk(before_jobs), f"send jobs unchanged ({len(before_jobs)} -> {len(after_jobs)})", {"before": before_jobs, "after": after_jobs})
    s.check(len(set(jk(after_jobs))) == len(after_jobs), "no duplicate send jobs", after_jobs)


class Listener:
    def __init__(self):
        self.received = []
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n)
                try:
                    outer.received.append(json.loads(raw))
                except ValueError:
                    outer.received.append({"raw": raw.decode(errors="replace")})
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, *a):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


NOTIFICATION_ONLY = ["reviewersChanged", "commentEdited", "commentDeleted"]


def sc_notification_only_not_delivered(h, s, d):
    lst = Listener()
    try:
        o = h.api(
            "alice",
            "POST",
            "/event-webhooks",
            {
                "name": f"harness {h.stamp}",
                "url": f"http://127.0.0.1:{lst.port}/hook",
                "events": ["feature.*"],
                "enabled": True,
                "projects": [],
                "tags": [],
                "environments": [],
                "payloadType": "json",
                "method": "POST",
                "headers": {},
            },
        )
        hook = o.get("webhookId") or (o.get("eventWebHook") or {}).get("id")
        if not hook:
            raise Fail(f"no webhook id in {o}")
        h.webhooks.append(hook)
        bob, dave, team = h.u["bob"], h.u["dave"], h.team
        d.request([user_ref(bob), team_ref(team)])
        d.processed("reviewRequested")
        d.approve("bob", "lgtm")
        d.processed("approved")
        d.patch_reviewers({"add": [user_ref(dave)], "allowNonApprovers": True})
        d.processed("reviewersChanged")
        d.comment("carol", f"cc {mention('Dave', dave)}")
        cid = obj(d.processed("commented")[-1]).get("commentId")
        d.edit_comment("carol", cid, "edited")
        d.processed("commentEdited")
        d.delete_comment("carol", cid)
        d.processed("commentDeleted")

        public = ["reviewRequested", "approved", "commented"]
        mine = lambda: [p for p in lst.received if ((p.get("data") or {}).get("object") or {}).get("version") == d.v
                        and ((p.get("data") or {}).get("object") or {}).get("featureId", h.feature) == h.feature]
        got = lambda: {p.get("event") for p in mine()}
        try:
            wait_until(lambda: all(f"feature.revision.{v}" in got() for v in public), "listener to receive the public events", timeout=TIMEOUT)
        except Fail as e:
            logs = mq(f'db.eventwebhooklogs.find({{eventWebHookId:"{hook}"}},{{_id:0,result:1,responseCode:1,error:1,url:1}}).limit(5).toArray()')
            s.check(False, "listener received public events (SSRF block?)", {"error": str(e), "received": [p.get("event") for p in lst.received], "logs": logs})
            return
        names = sorted(got())
        s.check(all(f"feature.revision.{v}" in names for v in public), "webhook got reviewRequested, approved, commented", names)
        bad = [n for n in names if n.split(".")[-1] in NOTIFICATION_ONLY]
        s.check(bad == [], "webhook got zero reviewersChanged/commentEdited/commentDeleted", names)

        only_ids = [e["id"] for v in NOTIFICATION_ONLY for e in d.events(v)]
        s.check(len(only_ids) == 3, "the three notification-only events were emitted (DB)", only_ids)
        jobs = mq(f'db.agendaJobs.countDocuments({{name:"eventWebHook","data.eventWebHookId":"{hook}","data.eventId":{{$in:{j(only_ids)}}}}})')
        s.check(jobs == 0, "no eventWebHook jobs queued for notification-only events", jobs)

        types = j([f"feature.revision.{v}" for v in NOTIFICATION_ONLY])
        q = urllib.parse.quote(types)
        listed = h.api("alice", "GET", f"/events?perPage=100&type={q}")
        s.check(listed.get("events") == [], "Events page list excludes notification-only types (filtered)", [e.get("event") for e in listed.get("events", [])])
        count = h.api("alice", "GET", f"/events/count?type={q}")
        s.check(count.get("count") == 0, "Events page count excludes notification-only types", count)
        recent = h.api("alice", "GET", "/events?perPage=200")
        rn = [e["event"] for e in recent.get("events", []) if e.get("objectId") == h.feature]
        s.check("feature.revision.approved" in rn and not [n for n in rn if n.split(".")[-1] in NOTIFICATION_ONLY],
                "Events page default list shows public events and hides notification-only ones", rn)
    finally:
        lst.close()


def sc_settings(h, s, d):
    orig = h.settings("bob")
    body = {
        "typeChannels": [
            {"type": "reviews.requested", "channels": ["email", "slack-dm"]},
            {"type": "reviews.commented", "channels": ["slack-dm"]},
        ],
        "muted": [{"type": "feature", "id": h.feature}],
        "teamAsks": [{"teamId": h.team, "channels": ["slack-dm"]}],
        "channelsEnabled": {"email": False, "slack-dm": True},
    }
    try:
        h.put_settings("bob", body)
        got = h.settings("bob")
        for k in body:
            s.check(got[k] == body[k], f"GET returns {k} identically", {"sent": body[k], "got": got[k]})
        st, o = h.put_settings("bob", {**body, "typeChannels": [{"type": "reviews.nudged", "channels": []}]}, expect=None)
        s.check(st == 400, f"reviews.nudged type rejected with 400 (got {st})", o)
        s.check(h.settings("bob") == got, "rejected PUT changed nothing", None)
    finally:
        h.put_settings("bob", orig)
    s.check(h.settings("bob") == orig, "original settings restored", None)


ON = {"email": True, "slack-dm": True}


def sc_muted(h, s, d):
    orig = {u: h.settings(u) for u in ["bob", "dave"]}
    try:
        h.put_settings("bob", {"typeChannels": [], "muted": [{"type": "feature", "id": h.feature}], "teamAsks": orig["bob"]["teamAsks"], "channelsEnabled": ON})
        h.put_settings("dave", {"typeChannels": [], "muted": [], "teamAsks": orig["dave"]["teamAsks"], "channelsEnabled": ON})
        d.request([user_ref(h.u["bob"]), user_ref(h.u["dave"])])
        ev = d.processed("reviewRequested")[0]
        rows = d.rows({"type": "reviews.requested"})
        s.check(keys(r["recipient"] for r in rows) == keys([user_ref(h.u["bob"]), user_ref(h.u["dave"])]),
                "muting keeps the in-app rows for both", rows)
        jb, jd = h.send_jobs(ev["id"], "bob"), h.send_jobs(ev["id"], "dave")
        s.check(len(jb) == 0, f"muted bob: zero send jobs (got {len(jb)})", jb)
        s.check(len(jd) >= 1, f"unmuted dave: one or more send jobs (got {len(jd)})", jd)
    finally:
        for u in orig:
            h.put_settings(u, orig[u])


def sc_generic_request(h, s, d):
    sc_request(h, s, d)


def sc_generic_reviewers_changed(h, s, d):
    sc_reviewers_changed(h, s, d)


def sc_generic_comment_delete(h, s, d):
    sc_comment_delete(h, s, d)


SCENARIOS = [
    ("request", sc_request, "feature"),
    ("reviewers_changed", sc_reviewers_changed, "feature"),
    ("verdict_folds", sc_verdict_folds, "feature"),
    ("mention", sc_mention, "feature"),
    ("edit_adds_mention", sc_edit_adds_mention, "feature"),
    ("comment_delete", sc_comment_delete, "feature"),
    ("publish_closes", sc_publish_closes, "feature"),
    ("retraction_reopens", sc_retraction_reopens, "feature"),
    ("read_state", sc_read_state, "feature"),
    ("idempotent", sc_idempotent, "feature"),
    ("notification_only_not_delivered", sc_notification_only_not_delivered, "feature"),
    ("settings", sc_settings, None),
    ("muted", sc_muted, "feature"),
    ("generic_request", sc_generic_request, "generic"),
    ("generic_reviewers_changed", sc_generic_reviewers_changed, "generic"),
    ("generic_comment_delete", sc_generic_comment_delete, "generic"),
]


def main():
    global VERBOSE
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--only", help="comma-separated scenario names")
    p.add_argument("--keep", action="store_true", help="keep the created feature, saved groups, webhook and rows")
    p.add_argument("-v", "--verbose", action="store_true")
    p.add_argument("--list", action="store_true")
    a = p.parse_args()
    VERBOSE = a.verbose
    if a.list:
        print("\n".join(n for n, _, _ in SCENARIOS))
        return 0
    chosen = SCENARIOS
    if a.only:
        want = [w.strip() for w in a.only.split(",") if w.strip()]
        unknown = [w for w in want if w not in {n for n, _, _ in SCENARIOS}]
        if unknown:
            print("unknown scenario(s):", ", ".join(unknown))
            return 2
        chosen = [x for x in SCENARIOS if x[0] in want]

    h = Harness()
    print(f"org {h.org}  feature {h.feature}  api {BASE}")
    busy = mq(
        f'db.events.distinct("objectId",{{organizationId:"{h.org}",event:/\\.revision\\./,dateCreated:{{$gt:new Date(Date.now()-60000)}}}})'
    )
    if busy:
        print(f"WARNING: other review activity in this org in the last minute ({', '.join(map(str, busy[:5]))}).")
        print("         Someone else acting as the same users can mark rows read or move badges; results may flake.")
    h.setup()
    results = []
    try:
        for name, fn, engine in chosen:
            print(f"\n== {name}")
            s = Scenario(name)
            t0 = time.time()
            err = None
            try:
                d = None
                if engine == "feature":
                    d = h.feature_draft(name)
                elif engine == "generic":
                    d = h.generic_draft(name)
                if d is not None:
                    print(f"   on {d}")
                fn(h, s, d)
            except Fail as e:
                err = str(e)
            except Exception as e:  # harness bug or unexpected response shape
                err = f"{type(e).__name__}: {e}\n{traceback.format_exc()}"
            if err:
                print("    ERROR", err[:3000])
            ok = not err and not s.failed
            results.append((name, ok, len(s.checks), len(s.failed), err, time.time() - t0))
    finally:
        if a.keep:
            print(f"\n--keep: left feature {h.feature}, saved groups {h.saved_groups}, webhooks {h.webhooks}")
        else:
            print()
            try:
                h.cleanup()
            except Exception as e:
                print("  cleanup failed:", e)

    print("\n" + "-" * 64)
    print(f"{'scenario':<34}{'result':<8}{'checks':<10}{'time':>6}")
    for name, ok, n, nf, err, dt in results:
        detail = f"{n - nf}/{n}" + (" err" if err else "")
        print(f"{name:<34}{'PASS' if ok else 'FAIL':<8}{detail:<10}{dt:>5.0f}s")
    print("-" * 64)
    failed = [r for r in results if not r[1]]
    print(f"{len(results) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
