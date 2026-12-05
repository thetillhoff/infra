#!/usr/bin/env python3
# Sprites for every video file, in the folder and the format of Stash 0.32, so that the player and
# "Clean Generated" of Stash treat them as their own.
import bisect
import ctypes
import json
import math
import os
import re
import shutil
import signal
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed

DEFAULT_COUNT = 81
DEFAULT_SIZE = 160
KEEP_DIR = "file-sprites-keep"
KEEP_SECONDS = 600  # a younger subfolder can belong to a merge that still runs
TMP_PREFIX = "file-sprites-tmp-"
TAG = "broken-file"
TIMEOUT = 600  # seconds for one ffmpeg call
KEYFRAME_CODECS = {"h264", "hevc", "mpeg4"}  # a decoder that ignores skip_frame writes every frame to disk
LIBC = ctypes.CDLL(None)
BROKEN = "Invalid data found when processing input"  # ffmpeg and ffprobe say this about a damaged file


class SkipFile(Exception):
    """A problem of this file only. The run continues."""


def broken(why):
    return BrokenVideo(f"broken video: {why}")


class BrokenVideo(SkipFile):
    """The content is damaged, unlike a file that is only missing or not readable."""


class TimedOut(Exception):
    pass


def die_with_parent():
    # PR_SET_PDEATHSIG: a cancel kills the task with SIGKILL, so it cannot stop its commands itself.
    LIBC.prctl(1, signal.SIGKILL)


def check_readable(path):
    try:
        with open(path, "rb") as f:
            f.read(1)
    except (FileNotFoundError, PermissionError) as e:
        raise SkipFile(e.strerror) from e


def log(level, text):
    print(f"\x01{level}\x02{text}", file=sys.stderr, flush=True)


# ---- the format of Stash --------------------------------------------------------------------
def sprite_interval(duration, settings):
    if not settings.get("useCustomSpriteInterval"):
        return duration / DEFAULT_COUNT
    low, high = settings.get("minimumSprites") or 0, settings.get("maximumSprites") or 0
    interval = settings.get("spriteInterval") or 0
    if interval <= 0:
        interval = duration / low
    else:
        count = math.ceil(duration / interval)
        if high > 0 and count > high:
            interval = duration / high
        if low > 0 and count < low:
            interval = duration / low
    return interval


def sprite_count(duration, settings):
    """The number of frames, rounded up to a square number. The float operations follow Stash."""
    count = math.ceil(duration / sprite_interval(duration, settings))
    return math.ceil(math.sqrt(count)) ** 2 or 1


def vtt_time(seconds):
    msec = int(seconds * 1000)
    sec, msec = divmod(msec, 1000)
    minutes, sec = divmod(sec, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02d}:{minutes:02d}:{sec:02d}.{msec:03d}"


def vtt(name, width, height, step, count):
    grid = math.ceil(math.sqrt(count))
    lines = ["WEBVTT", ""]
    for i in range(count):
        lines.append(f"{vtt_time(i * step)} --> {vtt_time((i + 1) * step)}")
        lines.append(f"{name}#xywh={width * (i % grid)},{height * (i // grid)},{width},{height}")
        lines.append("")
    return "\n".join(lines)


# ---- ffmpeg ---------------------------------------------------------------------------------
def run(args, timeout=TIMEOUT, log_output=False):
    try:
        done = subprocess.run(args, capture_output=True, text=True, errors="replace", timeout=timeout, preexec_fn=die_with_parent)
    except subprocess.TimeoutExpired as e:
        raise TimedOut(f"{args[0]} passed the time limit of {timeout} seconds") from e
    if done.returncode:
        if BROKEN in done.stderr:
            raise broken(done.stderr.strip()[-400:])
        raise RuntimeError(f"{args[0]} failed: {done.stderr.strip()[-400:]}")
    return done.stderr if log_output else done.stdout


def probe(path, count_frames=False):
    args = ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams"]
    data = json.loads(run(args + (["-count_frames"] if count_frames else []) + [path]))
    stream = next((s for s in data["streams"] if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if not stream:
        raise broken("no video stream")
    return stream, data.get("format", {})


def number(text):
    try:
        top, _, bottom = str(text).partition("/")
        return float(top) / float(bottom or 1)
    except (ValueError, ZeroDivisionError):
        return 0.0


def screenshot(source, out, scale, seconds=None, frame=None):
    base = ["ffmpeg", "-v", "error", "-y"]
    output = ["-frames:v", "1", "-c:v", "bmp", "-f", "image2", out]
    if frame is not None:
        run(base + ["-i", source, "-fps_mode", "passthrough", "-vf", f"select=eq(n\\,{frame}),{scale}"] + output)
    else:
        try:
            run(base + ["-ss", str(seconds), "-i", source, "-vf", scale] + output)
            failed = False
        except (RuntimeError, SkipFile):
            failed = True
        if failed or not os.path.exists(out):  # the fast seek failed: seek accurately
            if os.path.exists(out):
                os.remove(out)
            run(base + ["-i", source, "-ss", str(seconds), "-vf", scale] + output)
    if not os.path.exists(out):
        raise broken("ffmpeg wrote no frame")


def nearest_keyframes(times, duration, count):
    """The index of the keyframe for each tile, or None if one is more than half a tile away."""
    step, picks = duration / count, []
    for i in range(count):
        wanted = i * step
        at = bisect.bisect_left(times, wanted)
        near = min(range(max(0, at - 1), min(len(times), at + 1)), key=lambda k: abs(times[k] - wanted), default=None)
        if near is None or abs(times[near] - wanted) > step / 2:
            return None
        picks.append(near)
    return picks


def keyframe_screenshots(path, codec, scale, out_dir, duration, count):
    """Writes all frames with one ffmpeg call that decodes keyframes only. False: take each frame by itself."""
    if codec not in KEYFRAME_CODECS:
        return False

    def keyframes():
        return sorted(n for n in os.listdir(out_dir) if n.startswith("k"))

    # a video with only keyframes must not fill the disk
    thin = f"select='isnan(prev_selected_t)+gte(t-prev_selected_t,{duration / count / 4})'"
    picks = None
    try:
        text = run(["ffmpeg", "-hide_banner", "-nostats", "-y", "-skip_frame", "nokey", "-i", path, "-an", "-sn",
                    "-vf", f"{thin},{scale},showinfo", "-fps_mode", "passthrough", "-frames:v", str(4 * count + 4), "-c:v", "bmp", "-f", "image2",
                    "-start_number", "0", os.path.join(out_dir, "k%05d.bmp")], log_output=True)
        times = [float(t) for t in re.findall(r"showinfo.*pts_time:\s*([-0-9.]+)", text)]
        if len(times) == len(keyframes()):
            picks = nearest_keyframes(times, duration, count)
    except (RuntimeError, SkipFile, TimedOut) as e:  # the exact way reports a real problem of the file
        log("d", f"keyframe pass failed for {path}: {' '.join(str(e).split())}")
    if picks:
        names = keyframes()
        for i, k in enumerate(picks):
            os.link(os.path.join(out_dir, names[k]), os.path.join(out_dir, f"{i:05d}.bmp"))
    for name in keyframes():
        os.remove(os.path.join(out_dir, name))
    return bool(picks)


def make_sprite(file, settings, out_dir):
    """Writes the sprite and the VTT of one file into out_dir and returns both paths."""
    path, oshash = file["path"], file["oshash"]
    check_readable(path)
    try:
        return render(file, settings, out_dir)
    except Exception:
        check_readable(path)  # a file that went away during the run is a problem of this file only
        raise


def render(file, settings, out_dir):
    path, oshash = file["path"], file["oshash"]
    stream, container = probe(path)
    duration = number(stream.get("duration")) or number(container.get("duration"))
    if duration <= 0:
        raise broken("the duration is 0")
    fps = round(number(stream.get("avg_frame_rate")), 2) or number(stream.get("r_frame_rate"))
    frames = int(number(stream.get("nb_frames")))
    count = sprite_count(duration, settings)
    size = settings.get("spriteScreenshotSize") or DEFAULT_SIZE
    short = duration < 5 or 0 < frames <= count
    if short:
        frames = int(number(probe(path, count_frames=True)[0].get("nb_read_frames"))) or frames
    frames = frames or int(fps * duration)
    if not frames or not fps:
        raise broken("the number of frames or the frame rate is 0")
    portrait = int(stream.get("height", 0)) > int(stream.get("width", 0))
    scale = f"scale=-2:{size}" if portrait and not short else f"scale={size}:-2"
    if short or not keyframe_screenshots(path, stream.get("codec_name"), scale, out_dir, duration, count):
        for i in range(count):
            out = os.path.join(out_dir, f"{i:05d}.bmp")
            if short:
                screenshot(path, out, scale, frame=int(i * (frames - 1) / count + 0.5))
            else:
                screenshot(path, out, scale, seconds=i * (duration / count))
    grid = math.ceil(math.sqrt(count))
    sheet = os.path.join(out_dir, f"{oshash}_sprite.jpg")
    run(["ffmpeg", "-v", "error", "-y", "-start_number", "0", "-i", os.path.join(out_dir, "%05d.bmp"),
         "-vf", f"tile={grid}x{grid}", "-frames:v", "1", "-pix_fmt", "yuvj420p", "-q:v", "2", sheet])
    image = probe(sheet)[0]
    step = (frames - 1) / count / fps if short else (frames // count) / fps
    thumbs = os.path.join(out_dir, f"{oshash}_thumbs.vtt")
    with open(thumbs, "w") as f:
        f.write(vtt(os.path.basename(sheet), int(image["width"]) // grid, int(image["height"]) // grid, step, count))
    return sheet, thumbs


# ---- which files ----------------------------------------------------------------------------
def oshash_of(file):
    return next((p["value"] for p in file.get("fingerprints") or [] if p["type"] == "oshash"), None)


def select_files(scenes, file_ids=None, paths=None):
    """The files to work on, one for each oshash, each with the key "oshash"."""
    wanted, found = set(file_ids or []), {}

    def under(file):
        return any(file["path"] == p or file["path"].startswith(p.rstrip("/") + "/") for p in paths)

    if paths is not None:  # as Stash: a path selects the whole scene
        scenes = [s for s in scenes if any(under(f) for f in s["files"])]
    holders = {}
    for s in scenes:
        for f in s["files"]:
            holders.setdefault(f["id"], []).append(s["id"])
    for file in {f["id"]: f for s in scenes for f in s["files"]}.values():
        if file_ids is not None and file["id"] not in wanted:
            continue
        oshash = oshash_of(file)
        if not oshash:
            log("w", f"skipped, no oshash: {file['path']}")
            continue
        found.setdefault(oshash, dict(file, oshash=oshash, scenes=[]))["scenes"] += holders[file["id"]]
    return list(found.values())


def targets(generated, oshash):
    folder = os.path.join(generated, "vtt")
    return os.path.join(folder, f"{oshash}_sprite.jpg"), os.path.join(folder, f"{oshash}_thumbs.vtt")


def generate_all(files, settings, generated, overwrite, make=make_sprite):
    """Returns (made, skipped). A sprite that exists is neither, unless overwrite is set.
    SkipFile skips one file. Any other error stops the run."""
    files = [dict(f, oshash=f.get("oshash") or oshash_of(f)) for f in files]
    todo = [f for f in files if overwrite or not all(os.path.exists(t) for t in targets(generated, f["oshash"]))]
    os.makedirs(os.path.join(generated, "vtt"), exist_ok=True)
    workers = settings.get("parallelTasks") or 0
    if workers <= 0:
        workers = (os.cpu_count() or 1) // 4 + 1

    stop = threading.Event()

    def one(file):
        if stop.is_set():
            return False
        try:
            with tempfile.TemporaryDirectory(dir=generated, prefix=TMP_PREFIX) as out_dir:
                results = make(file, settings, out_dir)
                # os.replace makes a new inode: an existing sprite can be a hard link of the keep folder.
                for source, target in zip(results, targets(generated, file["oshash"])):
                    os.replace(source, target)
        except SkipFile:
            raise
        except BaseException:
            stop.set()
            raise
        return True

    made = skipped = 0
    error = None
    with ThreadPoolExecutor(max_workers=workers) as pool:
        jobs = {pool.submit(one, f): f for f in todo}
        for job in as_completed(jobs):
            try:
                made += job.result()
            except SkipFile as e:
                skipped += 1
                log("w", f"skipped {jobs[job]['path']}: {' '.join(str(e).split())}")
            except Exception as e:
                error = error or f"stopped at {jobs[job]['path']}: {' '.join(str(e).split())}"  # one line: the log splits at line ends
            log("p", str((made + skipped) / len(todo)))
    if error:
        raise RuntimeError(error)
    return made, skipped


def remove_leftovers(generated):
    """The frame folders of a cancelled run. Stash runs one job at a time, so no run uses them."""
    for name in os.listdir(generated):
        if name.startswith(TMP_PREFIX):
            shutil.rmtree(os.path.join(generated, name))


# ---- tag the broken videos -------------------------------------------------------------------
def recording(broken_hashes):
    """make_sprite, which also notes the oshash of each broken video."""
    def make(file, settings, out_dir):
        try:
            return make_sprite(file, settings, out_dir)
        except BrokenVideo:
            broken_hashes.add(file["oshash"])
            raise

    return make


def tag_broken(gql, files, broken_hashes):
    ids = sorted({i for f in files if f["oshash"] in broken_hashes for i in f["scenes"]})
    if not ids:
        return
    found = gql("query ($name: String!) { findTags(tag_filter: {name: {value: $name, modifier: EQUALS}}) { tags { id } } }",
                {"name": TAG})["findTags"]["tags"]
    tag = found[0]["id"] if found else gql("mutation ($name: String!) { tagCreate(input: {name: $name}) { id } }", {"name": TAG})["tagCreate"]["id"]
    gql("mutation ($ids: [ID!], $tag: ID!) { bulkSceneUpdate(input: {ids: $ids, tag_ids: {ids: [$tag], mode: ADD}}) { id } }",
        {"ids": ids, "tag": tag})
    log("i", f"{len(ids)} scenes got the tag {TAG}")


# ---- keep the sprites over a merge ----------------------------------------------------------
def keep(generated, hashes, now):
    token = f"{int(now)}-{uuid.uuid4().hex}"
    folder = os.path.join(generated, KEEP_DIR, token)
    os.makedirs(folder)
    for oshash in hashes:
        for source in targets(generated, oshash):
            if os.path.exists(source):
                os.link(source, os.path.join(folder, os.path.basename(source)))
    return token


def restore(generated, token):
    if not token or token in (".", "..") or os.path.basename(token) != token:
        raise ValueError("bad token")
    folder = os.path.join(generated, KEEP_DIR, token)
    if not os.path.isdir(folder):
        return
    for name in os.listdir(folder):
        target = os.path.join(generated, "vtt", name)
        if not os.path.exists(target):
            os.link(os.path.join(folder, name), target)
    shutil.rmtree(folder)


def purge(generated, now, dry_run):
    root = os.path.join(generated, KEEP_DIR)
    gone = []
    for name in os.listdir(root) if os.path.isdir(root) else []:
        started = name.split("-")[0]
        if started.isdigit() and now - int(started) >= KEEP_SECONDS:
            gone.append(name)
            log("i", f"{'would remove' if dry_run else 'removed'} kept sprites {name}")
            if not dry_run:
                shutil.rmtree(os.path.join(root, name))
    return gone


def remove_sprites(gql, generated, hashes):
    """Removes the sprites of deleted files, unless another file of Stash has the same oshash."""
    if any(os.path.basename(h) != h or h in ("", ".", "..") for h in hashes):
        raise ValueError("bad oshash")
    query = "query ($hash: String!) { findScenes(scene_filter: {oshash: {value: $hash, modifier: EQUALS}}) { count } }"
    unused = [h for h in hashes if not gql(query, {"hash": h})["findScenes"]["count"]]
    for oshash in unused:
        for path in targets(generated, oshash):
            if os.path.exists(path):
                os.remove(path)
    return len(unused)


# ---- the entry point ------------------------------------------------------------------------
def client(conn):
    scheme = conn.get("Scheme") or "http"
    url = f"{scheme}://localhost:{conn.get('Port') or 9999}/graphql"
    headers = {"Content-Type": "application/json"}
    cookie = conn.get("SessionCookie") or {}
    if cookie.get("Value"):
        headers["Cookie"] = f"{cookie['Name']}={cookie['Value']}"
    context = ssl._create_unverified_context() if scheme == "https" else None  # the target is this server itself

    def gql(query, variables=None):
        body = json.dumps({"query": query, "variables": variables or {}}).encode()
        answer = json.load(urllib.request.urlopen(urllib.request.Request(url, body, headers), context=context))
        if answer.get("errors"):
            raise RuntimeError("; ".join(e["message"] for e in answer["errors"]))
        return answer["data"]

    return gql


CONFIG = """{ configuration { general { generatedPath videoFileNamingAlgorithm parallelTasks spriteScreenshotSize
  useCustomSpriteInterval spriteInterval minimumSprites maximumSprites } } }"""
SCENES = """query ($ids: [ID!]) { findScenes(ids: $ids, filter: { per_page: -1 })
  { scenes { id files { id path fingerprints { type value } } } } }"""


def files_for(gql, args):
    def scenes(ids=None):
        return gql(SCENES, {"ids": ids})["findScenes"]["scenes"]

    ids, paths, file_ids = args.get("sceneIds"), args.get("paths"), args.get("fileIds")
    if not ids and not paths:
        return select_files(scenes(), file_ids=file_ids)
    chosen = select_files(scenes(ids), file_ids=file_ids) if ids else []
    chosen += select_files(scenes(), paths=paths) if paths else []
    return list({f["oshash"]: f for f in chosen}.values())


def handle(data):
    args = data.get("args") or {}
    gql = client(data["server_connection"])
    settings = gql(CONFIG)["configuration"]["general"]
    generated, mode = settings["generatedPath"], args.get("mode")
    if settings["videoFileNamingAlgorithm"] != "OSHASH":
        raise RuntimeError("file sprites need the file naming algorithm OSHASH")
    if mode == "keep":
        scenes = gql(SCENES, {"ids": args["sceneIds"]})["findScenes"]["scenes"]
        # Stash deletes the sprites of the primary file only. The primary file is the first one.
        return {"token": keep(generated, [h for h in (oshash_of(s["files"][0]) for s in scenes if s["files"]) if h], time.time())}
    if mode == "restore":
        restore(generated, args["token"])
        return {}
    if mode == "remove":
        return {"removed": remove_sprites(gql, generated, args.get("oshashes") or [])}
    if mode == "purge":
        return {"removed": len(purge(generated, time.time(), bool(args.get("dryRun"))))}
    if mode == "generate":
        remove_leftovers(generated)
        files, damaged = files_for(gql, args), set()
        try:
            made, skipped = generate_all(files, settings, generated, bool(args.get("overwrite")), recording(damaged))
        finally:
            tag_broken(gql, files, damaged)
        log("i", f"{made} sprites made, {skipped} files skipped")
        return f"{made} sprites made, {skipped} files skipped"
    raise RuntimeError(f"unknown mode: {mode}")


def main():
    try:
        print(json.dumps({"output": handle(json.load(sys.stdin))}))
    except Exception as e:  # Stash reads the error from the answer
        log("e", str(e))
        print(json.dumps({"error": str(e)}))


if __name__ == "__main__":
    main()
