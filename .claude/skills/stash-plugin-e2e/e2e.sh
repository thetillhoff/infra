#!/usr/bin/env bash
# Throwaway Stash for testing the plugins of ansible/roles/stash/files/plugins in a real browser.
#   e2e.sh up              start the container, set up the library, scan with phashes
#   e2e.sh sync            copy the plugins into the container and reload them
#   e2e.sh gql '<query>'   send a GraphQL request, print the answer
#   e2e.sh pw <flow.js>    run a Playwright flow in Docker (the flow opens http://127.0.0.1:$E2E_PORT)
#   e2e.sh wait            wait until no job runs
#   e2e.sh down            remove the container and its data folder
set -euo pipefail
NAME=${E2E_NAME:-stash-e2e}
PORT=${E2E_PORT:-19999}
DIR=${E2E_DIR:-$HOME/.cache/$NAME}
PLUGINS=$(cd "$(dirname "$0")/../../../ansible/roles/stash/files/plugins" && pwd)
URL=http://127.0.0.1:$PORT/graphql
PW_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble
# The image of blackhole: it holds the python3 that plugin tasks need.
STASH_IMAGE=stash-e2e-image
DOCKERDIR=$(cd "$PLUGINS/.." && pwd)

gql() { curl -s "$URL" -H 'Content-Type: application/json' -d "$(node -e 'console.log(JSON.stringify({query: process.argv[1]}))' "$1")"; }

case ${1:-} in
up)
	mkdir -p "$DIR/videos" "$DIR/config"
	if [ -z "$(ls -A "$DIR/videos")" ]; then
		for spec in 1280x720:440 854x480:550 1920x1080:660; do
			ffmpeg -v error -y -f lavfi -i "testsrc2=size=${spec%:*}:rate=30:duration=6" -f lavfi -i "sine=frequency=${spec#*:}:duration=6" \
				-c:v libx264 -crf 24 -pix_fmt yuv420p -c:a aac -shortest "$DIR/videos/test-${spec%:*}.mp4"
		done
	fi
	docker build -q -t "$STASH_IMAGE" "$DOCKERDIR" >/dev/null
	docker container inspect "$NAME" >/dev/null 2>&1 || \
		docker run -d --name "$NAME" -p "127.0.0.1:$PORT:9999" -v "$DIR/videos:/data:z" -v "$DIR/config:/root/.stash:z" "$STASH_IMAGE" >/dev/null
	until curl -s "$URL" -H 'Content-Type: application/json' -d '{"query":"{ systemStatus { status } }"}' | grep -q status; do sleep 1; done
	if curl -s "$URL" -H 'Content-Type: application/json' -d '{"query":"{ systemStatus { status } }"}' | grep -q SETUP; then
		gql 'mutation { setup(input: { configLocation: "/root/.stash/config.yml", stashes: [{ path: "/data", excludeVideo: false, excludeImage: true }], databaseFile: "/root/.stash/stash-go.sqlite", generatedLocation: "/root/.stash/generated", cacheLocation: "/root/.stash/cache", storeBlobsInDatabase: true, blobsLocation: "/root/.stash/blobs" }) }'
		sleep 6
	fi
	gql 'mutation { metadataScan(input: { scanGeneratePhashes: true }) }'
	;;
sync)
	mkdir -p "$DIR/config/plugins"
	for p in "$PLUGINS"/*/; do rm -rf "$DIR/config/plugins/$(basename "$p")"; cp -r "$p" "$DIR/config/plugins/"; done
	gql 'mutation { reloadPlugins }'
	;;
gql) gql "$2" ;;
pw)
	flow=$(realpath "$2")
	docker run --rm --init --ipc=host --userns=keep-id --network host -v "$(dirname "$flow"):/work:z" -w /work "$PW_IMAGE" \
		bash -c "npm install playwright@1.63.0 --no-save --silent >/dev/null 2>&1; node $(basename "$flow")"
	;;
wait) timeout 300 bash -c 'until curl -s "$0" -H "Content-Type: application/json" -d "{\"query\":\"{ jobQueue { id } }\"}" | grep -qE "\"jobQueue\":(null|\[\])"; do sleep 3; done' "$URL" ;;
down) docker rm -f "$NAME" >/dev/null && rm -rf "$DIR" ;;
*) sed -n '2,8p' "$0"; exit 1 ;;
esac
