# Move the Postgres databases to CloudNativePG

Plan to replace the six hand-written Postgres StatefulSets with [CloudNativePG](https://cloudnative-pg.io) (CNPG). Nothing is built yet. Each step names what is checked and what is not.

## Why

- Point-in-time restore. Today only Longhorn volume backups exist (crash-consistent, one per day).
- A defined path for major upgrades. Today each major needs a manual dump and restore.
- Metrics of the database (connections against `max_connections`, cache hit ratio) without a separate exporter.
- One spec for settings, users and resources.

CNPG is the most widely adopted Postgres operator for Kubernetes. The CNCF accepted it as an Incubating project in November 2026 ([CNCF blog](https://www.cncf.io/blog/2026/11/10/cloudnativepg-becomes-a-cncf-incubating-project/)). Its operand images are built on Debian slim ([postgres-containers](https://github.com/cloudnative-pg/postgres-containers)). Alpine is not a supported base. The operator accepts any compatible image, so an Alpine image can start, but the project tests and supports only Debian. The move from Alpine to Debian is therefore part of the gain, not a cost.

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

## Decision: replicate in the database, not in the volume

Each cluster runs 2 instances, and each instance has a volume with 1 Longhorn replica. The database replicates the data, so Longhorn must not replicate it a second time. The disk use stays the same as today (two copies). Effects:

- A node loss, a drain or a Talos upgrade takes one instance. The other becomes primary and CNPG clones a new replica. The switchover is short. With one instance on a replicated volume, the same event is a downtime of the whole pod restart. This matters for the planned blue/green nodegroup swap (`UPGRADE-TALOS.md`). Replication is asynchronous by default, so the last transactions of a crashed primary can be lost.
- The instances need two nodes. Each node had at least 7.8 GiB available at its lowest point in 7 days, so a second small instance fits.
- The two instances do not split the load. Each instance holds the full data and replays all WAL. Only the primary takes writes. A replica serves reads only for clients that use `<cluster>-ro`, and none of the apps do. A replica must be able to become the primary, and CNPG gives all instances of a cluster the same `resources`. So one instance keeps today's size and the cluster uses about twice the memory and CPU. Measured peaks over 7 days (unfreeable memory, CPU): umami 28 MiB and 18m, rahoff 32 MiB and 27m, tape 89 MiB and 36m, trading 148 MiB and 19m, federated-cloud-platform 165 MiB and 76m, manga-scraper 374 MiB (limit 512 MiB) and 76m. Splitting one instance into two half-size instances does not work for a database. Scaling out reads would need an app that reads from `-ro`.

## Decision: upgrade every database, after a per-app check

All databases move to the newest Postgres major that the app supports. The rehearsal (step 3) is the compatibility test, because a dump import accepts a newer target.

| App | Now | Evidence for Postgres 18 | Check before the move |
| --- | --- | --- | --- |
| umami | 17 | Umami needs 12.14 or newer and recommends 15. Prisma lists 18 as supported ([Prisma](https://www.prisma.io/docs/orm/reference/supported-databases)). No source names Umami with 18. | Run umami 3.5.1 against a throwaway 18 cluster |
| federated-cloud-platform | 18 | Runs 18 today | none |
| manga-scraper | 17 | Go with pgx v5.14.1. CI and the compose file use `postgres:17`. | Set CI to 18 and run the integration tests |
| tape | 17 | The compose file uses `postgres:16-alpine`, so tests do not match production | Set the compose file to 18 and run the tests |
| trading | 16 | Source is not on this machine | Read the source or run it against a throwaway 18 cluster |
| rahoff | 17 | Source is not on this machine | Read the source or run it against a throwaway 18 cluster |

## Decision: copy the data logically, never as files

CNPG can clone a running server with `bootstrap.pg_basebackup`. Do not use it here. The old images are Alpine (musl libc) and the CNPG images are Debian (glibc). A file copy keeps the sort order of text indexes from musl, and glibc sorts differently. The indexes then return wrong results until a `REINDEX`. A physical copy also needs the same major version.

Use a logical copy: `bootstrap.initdb.import` (dump and restore), or logical replication for the lowest downtime. Reopen this decision if the old images change to Debian.

The new clusters use the CNPG defaults for the locale: `localeCollate` and `localeCType` are `C` ([CNPG bootstrap docs](https://cloudnative-pg.io/docs/current/bootstrap)). Today the databases are `en_US.utf8` on musl, which sorts in byte order, like `C`. Verified on the umami database: `order by` gives `A B a b z ä`, and PostgreSQL warns that the database has no collation version. So the sort order does not change, and glibc updates cannot change it. One difference stays: with `C`, `lower`, `upper`, `ILIKE` and `\w` fold only ASCII letters. The old umami database also folds `Ä` to `ä`. The rehearsal checks this per app. If an app depends on it, set `localeProvider: builtin` and `builtinLocale: C.UTF-8` (PostgreSQL 17 and newer). That keeps the byte order, folds Unicode and needs no glibc.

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
2. Backups. Install the Barman Cloud plugin. Archive WAL and base backups to a new bucket at the existing S3 provider (Backblaze). Then add a `ScheduledBackup`. This is the backup to restore from. With the StorageClass option C it is the only backup. The plugin docs name Hetzner Object Storage and "any S3-compatible" store. Backblaze with the plugin is not verified: test one backup and one restore before the first migration. Creating the bucket and its key is a manual step outside this repo (the existing backup bucket is `hydra-k8s-backup`); the key then goes into a SOPS secret.
3. Rehearse on a copy. For the database to move, create a throwaway Cluster in its namespace with `bootstrap.initdb.import` from the old server. Check the row counts, the app against it (also non-ASCII text in `lower`, `ILIKE` and search, because the new `C` locale folds only ASCII), and the time it took. Delete the throwaway Cluster.
4. Cutover (per database, low-risk first: umami, rahoff, tape, manga-scraper, trading, federated-cloud-platform). Umami is first and is the pilot: it holds 0.06 GiB, and only the umami pod connects to it (`NetworkPolicy` `db`):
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

- **Open:** which class do the instance volumes use?
  - **A:** A new class `longhorn-single-replica`: 1 Longhorn replica, `dataLocality: best-effort`, no `recurringJobSelector` override (so the volumes join the group `default` and the daily Longhorn backup runs), reclaim policy `Delete`. Keeps a second backup layer next to the CNPG backup. `Delete` is needed because CNPG deletes and recreates replica volumes, and `Retain` would leave an orphan volume each time. A Longhorn backup stays in the backup target after the volume is gone. The backups of two instances cost a little extra storage.
  - **B:** The default class `longhorn` (2 replicas) and 1 instance per cluster. Same cost as today, and no failover: a node loss restarts the pod on another node.
  - **C:** `longhorn-scratch`. No Longhorn backup, so the CNPG backup is the only one.
  - Recommendation: **A**. It halves the Longhorn replicas, which the second instance replaces, and keeps both backup layers. The CNPG backup is still the one to restore from: it is consistent and has point-in-time recovery, while a Longhorn backup of a running database is only crash-consistent.
- **Open:** how do the apps reach the new database?
  - **A:** Change the host in each app to `<cluster>-rw`. One line per app. Needs a manifest change at cutover.
  - **B:** Add a managed service named like the old one (`managed.services.additional`, selector `rw`). The apps stay unchanged. Not verified: whether CNPG accepts the name of an existing Service, so delete the old one first.
  - Recommendation: **A**. It is explicit and needs no special case.
- **Open:** does federated-cloud-platform justify logical replication, or is a few minutes of downtime fine?
  - **A:** Dump and restore. Simple. Downtime grows with the data (5.5 GiB now). Measure it in the rehearsal.
  - **B:** Logical replication. About one minute. Needs a restart of the old server, primary keys and more steps.
  - Recommendation: **A**, unless the rehearsal shows more than a few minutes.

## Not checked

- The tables of each database for primary keys.
- How many databases and roles each server holds (decides `microservice` against `monolith` import).
- Backblaze with the Barman Cloud plugin, and its need for cert-manager.
- Pod Security `restricted` against the CNPG pods.
- Postgres 18 against the apps: umami, trading and rahoff are open (see the table). The source of trading and rahoff is not on this machine.
- The CNPG docs were read from the GitHub `main` branch, not the published site, which returned empty pages. `main` can be ahead of release 1.31.
