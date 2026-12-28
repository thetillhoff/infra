# Move the Postgres databases to CloudNativePG

Plan to replace the six hand-written Postgres StatefulSets with [CloudNativePG](https://cloudnative-pg.io) (CNPG). Nothing is built yet. Each step names what is checked and what is not.

## Why

- Point-in-time restore. Today only Longhorn volume backups exist (crash-consistent, one per day).
- A defined path for major upgrades. Today each major needs a manual dump and restore.
- Metrics of the database (connections against `max_connections`, cache hit ratio) without a separate exporter.
- One spec for settings, users and resources.

CNPG gives no high availability here: Longhorn already replicates the volume, so each cluster runs one instance.

## Current state (read from `kubernetes/apps/hydra/`)

| App | Image | Used data (PVC size) |
| --- | --- | --- |
| rahoff | `postgres:17.11-alpine` | 0.06 GiB (5 Gi) |
| umami | `postgres:17.11-alpine` | 0.06 GiB (1 Gi) |
| tape | `postgres:17.11-alpine` | 0.11 GiB (5 Gi) |
| trading | `postgres:16.15-alpine` | 1.8 GiB (10 Gi) |
| manga-scraper | `postgres:17.11-alpine` | 2.1 GiB (8 Gi) |
| federated-cloud-platform | `postgres:18.6-alpine` | 5.5 GiB (10 Gi) |

All run one replica. The cluster runs Kubernetes 1.36.5. CNPG 1.31 supports 1.35 to 1.37 and Postgres 15 to 19.

## Decision: copy the data logically, never as files

CNPG can clone a running server with `bootstrap.pg_basebackup`. Do not use it here. The old images are Alpine (musl libc) and the CNPG images are Debian (glibc). A file copy keeps the sort order of text indexes from musl, and glibc sorts differently. The indexes then return wrong results until a `REINDEX`. A physical copy also needs the same major version.

Use a logical copy: `bootstrap.initdb.import` (dump and restore), or logical replication for the lowest downtime. Reopen this decision if the old images change to Debian.

## Downtime

| Method | Downtime | Use for |
| --- | --- | --- |
| Dump and restore (`initdb.import`) | The time of dump plus restore with writes stopped. Seconds to a few minutes for these sizes. | All databases except possibly federated-cloud-platform |
| Logical replication (`Publication` and `Subscription`) | About one minute, independent of size. | Federated-cloud-platform, if a few minutes is too much |

Logical replication needs more on the old server:

- `wal_level=logical`. This restarts the old Postgres once (seconds of downtime, before the real cutover).
- Every replicated table needs a primary key or a replica identity. Not checked.
- Schema changes, sequences and large objects are not replicated. Copy the schema first (`initdb.import` with `schemaOnly: true`) and run `kubectl cnpg subscription sync-sequences` at cutover. No Atlas migration may run during the sync.
- The CNPG docs show only a CNPG-to-CNPG example. They state that any Postgres 10 or newer can publish. Test it with the real source first.

## Steps

1. Operator. Add a `controller-cnpg` Kustomization with the HelmRelease `cnpg/cloudnative-pg` (repo `https://cloudnative-pg.github.io/charts`). Each app Kustomization gets `dependsOn: controller-cnpg`, because the Cluster CRD must exist first.
2. Backups. Install the Barman Cloud plugin. Archive WAL and base backups to a new bucket at the existing S3 provider (Backblaze). Then add a `ScheduledBackup`. Keep the Longhorn backups as a second layer. The plugin docs name Hetzner Object Storage and "any S3-compatible" store. Backblaze with the plugin is not verified: test one backup and one restore before the first migration.
3. Rehearse on a copy. For the database to move, create a throwaway Cluster in its namespace with `bootstrap.initdb.import` from the old server. Check the row counts, the app against it, and the time it took. Delete the throwaway Cluster.
4. Cutover (per database, low-risk first: rahoff, umami, tape, manga-scraper, trading, federated-cloud-platform):
   1. Scale the writers of the database to 0.
   2. Create the real Cluster with `bootstrap.initdb.import` (or finish the sync, for logical replication).
   3. Point the app at the new service (see the open question).
   4. Scale the app up. Check the logs and one request.
5. Keep the old StatefulSet and its PVC for one week, scaled to 0. Longhorn uses `reclaimPolicy: Retain`, so the data stays. Rollback means pointing the app back and scaling the old StatefulSet up. Writes after the cutover are not in the old database.
6. After the week, delete the old manifests and the old PVC.
7. Add the scrape annotations to the CNPG pods and the alerts for connections and cache hit ratio. Not checked: the Prometheus here scrapes by annotation (`kubernetes-pods` job), and CNPG documents a `PodMonitor` for port 9187. Annotations through `inheritedMetadata` are not verified.

## Things that break at the namespace level

- The federated-cloud-platform `NetworkPolicy` for Postgres selects the old pod labels. The new pods carry `cnpg.io/cluster`.
- federated-cloud-platform has a `LimitRange`, trading has a `ResourceQuota`. The CNPG pods (an init container and the instance manager) need explicit resources.
- umami and trading enforce the Pod Security level `restricted`. Not checked: whether the CNPG pods and its init job pass.
- The Atlas init containers of federated-cloud-platform run against the database host. They need the new host name.

## Open questions

- **Open:** how do the apps reach the new database?
  - **A:** Change the host in each app to `<cluster>-rw`. One line per app. Needs a manifest change at cutover.
  - **B:** Add a managed service named like the old one (`managed.services.additional`, selector `rw`). The apps stay unchanged. Not verified: whether CNPG accepts the name of an existing Service, so delete the old one first.
  - Recommendation: **A**. It is explicit and needs no special case.
- **Open:** which Postgres major do the new clusters run?
  - **A:** Each database keeps its major, then upgrades later with CNPG (offline `pg_upgrade`, the whole cluster is down).
  - **B:** All land on 18. A dump import allows a newer target. This ends the open item "Decide on the PostgreSQL majors". Each app must be checked against 18; only federated-cloud-platform runs it today.
  - Recommendation: **B**, one database at a time, with the rehearsal as the compatibility test.
- **Open:** does federated-cloud-platform justify logical replication, or is a few minutes of downtime fine?
  - **A:** Dump and restore. Simple. Downtime grows with the data (5.5 GiB now). Measure it in the rehearsal.
  - **B:** Logical replication. About one minute. Needs a restart of the old server, primary keys and more steps.
  - Recommendation: **A**, unless the rehearsal shows more than a few minutes.

## Not checked

- The tables of each database for primary keys.
- How many databases and roles each server holds (decides `microservice` against `monolith` import).
- Backblaze with the Barman Cloud plugin, and its need for cert-manager.
- Pod Security `restricted` against the CNPG pods.
- The CNPG docs were read from the GitHub `main` branch, not the published site, which returned empty pages. `main` can be ahead of release 1.31.
