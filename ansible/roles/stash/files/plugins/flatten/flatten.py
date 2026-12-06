#!/usr/bin/env python3
# Moves a video out of a folder that only repeats its name, and removes empty folders.
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path += [os.path.join(HERE, "..", name) for name in ("empty-folders", "file-sprites")]
from file_sprites import client, log
from remove_empty_folders import library_folders, prune_tree

VIDEO = {".mp4", ".mkv", ".avi", ".wmv", ".mov", ".m4v", ".flv", ".webm", ".mpg", ".mpeg", ".rmvb", ".ts"}
MIN_PART = 10  # a shorter name inside a longer one is a category such as "anal", not a repeat


def repeats(folder_name, file_name):
    if "[" in folder_name:  # the words in brackets exist only in the folder name
        return False
    folder, stem = (re.sub(r"[\W_]+", "", t.lower()) for t in (folder_name, os.path.splitext(file_name)[0]))
    short, long = sorted((folder, stem), key=len)
    return bool(short) and (short == long or (len(short) >= MIN_PART and short in long))


def only_video(folder):
    """The path of the video that is the one entry of the folder and repeats its name, else None."""
    entries = os.listdir(folder)
    if len(entries) != 1:
        return None
    path = os.path.join(folder, entries[0])
    if os.path.islink(path) or not os.path.isfile(path) or os.path.splitext(path)[1].lower() not in VIDEO:
        return None
    return path if repeats(os.path.basename(folder), entries[0]) else None


def holds_no_file(folder):
    with os.scandir(folder) as entries:
        return all(e.is_dir(follow_symlinks=False) and holds_no_file(e.path) for e in entries)


def scan(roots):
    """The moves, the moves that a taken name blocks, and the topmost empty folders. A folder
    directly in a library folder stays, because such a folder is often an inbox."""
    found = {"moves": [], "taken": [], "empty": []}

    def walk(folder, depth):
        if depth >= 2 and holds_no_file(folder):
            found["empty"].append(folder)
            return
        if depth >= 1 and (video := only_video(folder)):
            taken = os.path.exists(os.path.join(os.path.dirname(folder), os.path.basename(video)))
            found["taken" if taken else "moves"].append(video)
            return
        for entry in sorted(os.scandir(folder), key=lambda e: e.name):
            if entry.is_dir(follow_symlinks=False):
                walk(entry.path, depth + 1)

    for root in roots:
        walk(os.path.normpath(root), 0)
    return found


def apply(roots, moves, empty, move, progress=lambda share: None):
    """Does what the page listed, if a new scan still lists it. Returns (done, failures)."""
    now = scan(roots)
    allowed_moves, allowed_empty = set(now["moves"]), set(now["empty"])
    done, failed, total = 0, [], len(moves) + len(empty)
    for i, path in enumerate(moves + empty):
        try:
            if i < len(moves):
                if path not in allowed_moves:
                    raise RuntimeError("it changed since the list was made")
                folder = os.path.dirname(path)
                move(path, os.path.dirname(folder))
                os.rmdir(folder)  # fails when anything is left
                log("i", f"moved {path}")
            else:
                if path not in allowed_empty:
                    raise RuntimeError("it is not an empty folder any more")
                prune_tree(path, [])
                log("i", f"removed {path}")
            done += 1
        except (OSError, RuntimeError) as e:
            failed.append(f"{path}: {e}")
            log("e", failed[-1])
        progress((i + 1) / total)
    return done, failed


def stash_mover(gql):
    def move(path, folder):
        file = gql("query ($path: String) { findFile(path: $path) { id } }", {"path": path})["findFile"]
        gql("mutation ($input: MoveFilesInput!) { moveFiles(input: $input) }", {"input": {"ids": [file["id"]], "destination_folder": folder}})

    return move


def main():
    try:
        data = json.load(sys.stdin)
        args = data.get("args") or {}
        roots = library_folders(data["server_connection"])
        if args.get("mode") == "scan":
            output = scan(roots)
        elif args.get("mode") == "apply":
            done, failed = apply(roots, args.get("moves") or [], args.get("empty") or [], stash_mover(client(data["server_connection"])), lambda p: log("p", str(p)))
            output = f"{done} done, {len(failed)} failed"
            if failed:
                print(json.dumps({"error": f"{output}, see Settings, Logs"}))
                return
        else:
            output = "Start this on the page /flatten."
        print(json.dumps({"output": output}))
    except Exception as e:  # Stash reads the error from the answer
        log("e", str(e))
        print(json.dumps({"error": str(e)}))


if __name__ == "__main__":
    main()
