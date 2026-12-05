#!/usr/bin/env python3
# Makes the missing sprites of Stash on another machine, with the code of the plugin file-sprites
# and with the keyframe pass on a VAAPI GPU. run.sh starts it.
import json
import os
import sys
import urllib.request

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "plugins", "file-sprites"))
import file_sprites as fs

HW = ["-hwaccel", "vaapi", "-hwaccel_device", "/dev/dri/renderD128", "-hwaccel_output_format", "vaapi"]


def gpu_args(args):
    """The keyframe pass of the plugin for the GPU, or None for every other command."""
    if args[0] != "ffmpeg" or "-skip_frame" not in args:
        return None
    out = list(args)
    vf = out.index("-vf") + 1
    for width, height in (("160", "-2"), ("-2", "160")):
        out[vf] = out[vf].replace(f",scale={width}:{height},", f",scale_vaapi=w={width}:h={height}:format=nv12,hwdownload,format=nv12,")
    if out[vf] == args[vf]:
        return None
    at = out.index("-i")
    return out[:at] + HW + out[at:]


def with_gpu(run):
    def wrapped(args, *rest, **kwargs):
        gpu = gpu_args(args)
        if gpu:
            try:
                return run(gpu, *rest, **kwargs)
            except (RuntimeError, fs.SkipFile) as e:  # a codec that the GPU cannot decode
                fs.log("d", f"GPU pass failed: {' '.join(str(e).split())}")
                folder = os.path.dirname(args[-1])
                for name in os.listdir(folder):
                    if name.startswith("k"):
                        os.remove(os.path.join(folder, name))
        return run(args, *rest, **kwargs)

    return wrapped


def todo(files, remote, videos):
    """The files without a sprite on the server, with the path of this machine."""
    return [dict(f, path=f["path"].replace("/data", videos, 1)) for f in files
            if not {f"{f['oshash']}_sprite.jpg", f"{f['oshash']}_thumbs.vtt"} <= remote]


def client(url, key):
    def gql(query, variables=None):
        body = json.dumps({"query": query, "variables": variables or {}}).encode()
        request = urllib.request.Request(f"{url}/graphql", body, {"Content-Type": "application/json", "ApiKey": key})
        answer = json.load(urllib.request.urlopen(request, timeout=300))
        if answer.get("errors"):
            raise RuntimeError("; ".join(e["message"] for e in answer["errors"]))
        return answer["data"]

    return gql


def main(gql, existing, videos, out, workers, limit):
    settings = gql(fs.CONFIG)["configuration"]["general"]
    if settings["videoFileNamingAlgorithm"] != "OSHASH":
        raise RuntimeError("file sprites need the file naming algorithm OSHASH")
    if (settings.get("spriteScreenshotSize") or 160) != 160:
        raise RuntimeError("the GPU pass supports the sprite size 160 only")
    with open(existing) as f:
        remote = set(f.read().split())
    files = todo(fs.select_files(gql(fs.SCENES)["findScenes"]["scenes"]), remote, videos)
    print(f"{len(files)} files have no sprite", flush=True)
    os.makedirs(out, exist_ok=True)
    fs.remove_leftovers(out)
    fs.run = with_gpu(fs.run)
    broken = set()
    try:
        made, skipped = fs.generate_all(files[:limit or None], dict(settings, parallelTasks=workers), out, False, fs.recording(broken))
    finally:
        fs.tag_broken(gql, files, broken)
    print(f"{made} sprites made, {skipped} files skipped", flush=True)


if __name__ == "__main__":
    if not os.environ.get("STASH_API_KEY"):
        sys.exit("STASH_API_KEY is empty")
    main(client(os.environ["STASH_URL"], os.environ["STASH_API_KEY"]), "/work/existing.txt", "/videos", "/work",
         int(os.environ.get("WORKERS") or 4), int(os.environ.get("LIMIT") or 0))
