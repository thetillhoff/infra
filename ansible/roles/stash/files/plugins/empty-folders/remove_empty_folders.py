#!/usr/bin/env python3
# Removes the given folders when they hold no entries at all, with the empty folders below them,
# then the empty folders above them. It never removes a library folder of Stash or anything outside one.
import json
import os
import ssl
import sys
import urllib.request


def inside(path, roots):
    return any(path.startswith(root + "/") for root in roots)


def prune_tree(folder, removed):
    for entry in os.scandir(folder):
        if entry.is_dir(follow_symlinks=False):
            prune_tree(entry.path, removed)
    if not os.listdir(folder):
        os.rmdir(folder)
        removed.append(folder)


def clean(folder, roots):
    """Returns the removed folders. A folder is removed only with `os.rmdir`, which fails on an entry."""
    roots = [os.path.normpath(r) for r in roots]
    folder = os.path.normpath(folder)
    removed = []
    if not inside(folder, roots):
        return removed
    if os.path.isdir(folder) and not os.path.islink(folder):
        prune_tree(folder, removed)
    parent = os.path.dirname(folder)
    while inside(parent, roots) and os.path.isdir(parent) and not os.listdir(parent):
        os.rmdir(parent)
        removed.append(parent)
        parent = os.path.dirname(parent)
    return removed


def log(level, text):
    print(f"\x01{level}\x02{text}", file=sys.stderr, flush=True)


def library_folders(conn):
    scheme = conn.get("Scheme") or "http"
    url = f"{scheme}://localhost:{conn.get('Port') or 9999}/graphql"
    headers = {"Content-Type": "application/json"}
    cookie = conn.get("SessionCookie") or {}
    if cookie.get("Value"):
        headers["Cookie"] = f"{cookie['Name']}={cookie['Value']}"
    context = ssl._create_unverified_context() if scheme == "https" else None  # the target is this server itself
    body = json.dumps({"query": "{ configuration { general { stashes { path } } } }"}).encode()
    answer = json.load(urllib.request.urlopen(urllib.request.Request(url, body, headers), context=context))
    return [s["path"] for s in answer["data"]["configuration"]["general"]["stashes"]]


def main():
    data = json.load(sys.stdin)
    folders = (data.get("args") or {}).get("folders") or []
    roots = library_folders(data["server_connection"])
    if not roots:  # without the library folders nothing is safe to remove
        print(json.dumps({"error": "no library folder found"}))
        return
    count = 0
    for folder in folders:
        try:
            for path in clean(folder, roots):
                log("i", f"removed {path}")
                count += 1
        except OSError as e:
            log("e", f"{folder}: {e}")
    print(json.dumps({"output": f"{count} folders removed"}))


if __name__ == "__main__":
    main()
