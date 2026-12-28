# tape

The tracker of the `tape` repo (`tracker/`) and its Postgres. The tracker reads the `handles` table, watches
each handle that is not ignored and not `off`, and logs status, viewers, followers and tips. It keeps no video,
audio or chat. Full recording is not in the cluster.

- The tracker needs the session cookie of a logged-in account for the room data and the tips. Replace the
  placeholder in `tape-session.secret.yaml` with `sops edit`. The cookie is `TAPE_SESSIONID` in `~/tape.conf`.
  An expired cookie makes the tracker stop with an error and the pod restart, so a crash loop means the cookie is dead.
- The table `handles` is empty at first. The one-way import of `handles.txt` is in `tracker/README.md` of the tape repo.
- The tracker and the api apply the numbered SQL files of `tracker/migrations/` at start (`store.init`). There is no migration job.
- One replica with `Recreate`: two trackers at once would write every viewer row twice.
- Nothing is public. The api is reachable over the tailnet only, through the `tape-proxy` of `private-endpoints`.
- Handle pods: the manager (service account `tracker`, Role `tracker`) creates a Deployment and a Service per `full` handle,
  and per handle that someone opens in the live view. The image `tape-stream` comes from `POD_IMAGE` of the tracker.
  `tape-proxy` routes `/live/<service>/` to the pod. The ResourceQuota limits CPU and memory, not the pod count.
  Manager port 8080 is open to the api and the handle pods only (`networkPolicy-tracker.yaml`).
  The pod of a recorded handle (mode `record`, an open recording, or raw data that waits for its encode) mounts a claim `raw-<pod name>` of 20Gi (class `longhorn-static`, reclaim policy Delete) at `/data`. The manager creates and deletes the claims (`persistentvolumeclaims` in `role-tracker.yaml`), and `requests.storage` of the quota caps them at 10 handles.
  Port 8080 of a handle pod is open to the `tape-proxy` and to the tracker, which tells the pod to read its rules again (`networkPolicy-handle-pods.yaml`).
- The memory and CPU values of the tracker are start values. Read `kubectl top` after a day with real handles.
