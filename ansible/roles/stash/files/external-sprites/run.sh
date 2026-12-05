#!/usr/bin/env bash
# Usage: [LIMIT=10] [WORKERS=4] ./run.sh generate | upload
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd -P)
work=${WORK:-$HOME/.cache/stash-sprites}
videos=${VIDEOS:-/run/media/$USER/public/videos}
host=user@blackhole.lan
ssh_cmd="ssh -i $HOME/.ssh/id_blackhole"
remote=/mnt/hot/stash/generated/vtt
export STASH_URL=${STASH_URL:-https://blackhole.deer-alphard.ts.net}

mkdir -p "$work/vtt"
case ${1:-} in
generate)
    STASH_API_KEY=${STASH_API_KEY:-$(sops decrypt "$here/api-key.secret.txt")}
    export STASH_API_KEY
    # A second run removes the frame folders of the first one.
    exec 9>"$work/lock"
    flock -n 9 || { echo "another run uses $work" >&2; exit 1; }
    ls "$videos" >/dev/null # starts the automount
    $ssh_cmd "$host" "ls $remote" >"$work/existing.txt"
    docker build -q -t stash-external-sprites "$here" >/dev/null
    # The container does not resolve Tailscale names, so the host does it.
    name=${STASH_URL#*://}
    address=$(getent ahostsv4 "$name" | awk 'NR == 1 { print $1 }')
    docker run --rm --init --add-host "$name:$address" --security-opt label=disable --device /dev/dri \
        -e STASH_API_KEY -e STASH_URL -e LIMIT -e WORKERS -e PYTHONDONTWRITEBYTECODE=1 \
        -v "$here/..:/code:ro" -v "$videos:/videos:ro" -v "$work:/work" \
        stash-external-sprites python3 /code/external-sprites/external_sprites.py
    ;;
upload)
    # ponytail: an old half pair on the server stays; delete it there to make the pair again.
    rsync -r --ignore-existing --chmod=F644 -e "$ssh_cmd" --rsync-path="sudo -n rsync" --info=stats1 "$work/vtt/" "$host:$remote/"
    rm -r "$work/vtt"
    ;;
*)
    echo "usage: $0 generate | upload" >&2
    exit 2
    ;;
esac
