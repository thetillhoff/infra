# manga-scraper

Postgres, api and ui. A migrations init container applies the schema. The atlas image is built by the CI of the manga-scraper repo, so the database follows the image.

- The UI is only at `manga.internal.thetillhoff.de`. Sign-in is by passkey, and only an admin can start crawls. Before a public route, read "Accounts" in the `api/README.md` of the manga-scraper repo: `AUTH_ORIGINS` and the sign-in limit need a review.
- The api runs Chromium. It runs as one replica, because the crawl lock per source is in the process. Limits: 1.5Gi memory, 256Mi `/dev/shm`, and a ResourceQuota in the namespace.
- Api and ui roll with `maxUnavailable: 0`: the reader keeps the old pod until the new pod passes its probe.
- The page-store PVC of the api is ReadWriteOnce, so its pods prefer one node. A surged pod on another node waits on a multi-attach error while the old pod serves.
