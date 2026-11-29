#!/usr/bin/env python3
# Runs the operations that the Bulk Rename pages send, as a Stash task, so the work shows in the task view.
# The pages decide everything. This script only sends each GraphQL operation back to Stash.
import json
import ssl
import sys
import urllib.request


def log(level, text):
    print(f"\x01{level}\x02{text}", file=sys.stderr, flush=True)


def main():
    data = json.load(sys.stdin)
    conn = data["server_connection"]
    groups = (data.get("args") or {}).get("ops") or []
    scheme = conn.get("Scheme") or "http"
    url = f"{scheme}://localhost:{conn.get('Port') or 9999}/graphql"
    headers = {"Content-Type": "application/json"}
    cookie = conn.get("SessionCookie") or {}
    if cookie.get("Value"):
        headers["Cookie"] = f"{cookie['Name']}={cookie['Value']}"
    context = ssl._create_unverified_context() if scheme == "https" else None  # the target is this server itself

    def gql(query, variables):
        request = urllib.request.Request(url, json.dumps({"query": query, "variables": variables}).encode(), headers)
        body = json.load(urllib.request.urlopen(request, context=context))
        if body.get("errors"):
            raise RuntimeError("; ".join(e["message"] for e in body["errors"]))

    failed = []
    for i, group in enumerate(groups):
        for op in group:  # a group stops at its first failure: a title must not change when the move failed
            try:
                gql(op["query"], op["variables"])
                log("i", op["label"])
            except Exception as e:  # report and go on with the next group
                failed.append(op["label"])
                log("e", f"{op['label']}: {e}")
                break
        log("p", (i + 1) / len(groups))
    summary = f"{len(groups) - len(failed)} of {len(groups)} done"
    log("i", summary)
    print(json.dumps({"error": f"{len(failed)} failed, see the task log: {summary}"} if failed else {"output": summary}))


main()
