#!/usr/bin/env python3
# Which files of Stash are not on the disk. The browser cannot see that, so the plugin asks here.
import json
import os
import sys

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "file-sprites"))
from file_sprites import client

FILES = "query ($ids: [ID!]) { findFiles(ids: $ids, filter: { per_page: -1 }) { files { id path } } }"


def missing_ids(files):
    """Only "not there" counts: any other error is not proof that a file is gone."""
    gone = []
    for file in files:
        try:
            os.stat(file["path"])
        except (FileNotFoundError, NotADirectoryError):
            gone.append(file["id"])
        except OSError:
            pass
    return gone


def main():
    try:
        data = json.load(sys.stdin)
        ids = (data.get("args") or {}).get("fileIds") or []
        files = client(data["server_connection"])(FILES, {"ids": ids})["findFiles"]["files"] if ids else []
        print(json.dumps({"output": {"missing": missing_ids(files)}}))
    except Exception as e:  # Stash reads the error from the answer
        print(json.dumps({"error": str(e)}))


if __name__ == "__main__":
    main()
