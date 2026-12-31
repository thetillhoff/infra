import * as pulumi from "@pulumi/pulumi";
import * as b2 from "@pulumi/b2";
import * as command from "@pulumi/command";
import { join } from "path";

// Private Backblaze B2 bucket for the media files of an app, with a key that
// only reaches this bucket. The key goes into a SOPS-encrypted Secret file in the repo:
// commit it and add it to kubernetes/apps/hydra/tape/kustomization.yaml (Flux creates the
// namespace, so Pulumi never writes into the cluster).
const secretFile = "kubernetes/apps/hydra/tape/b2.secret.yaml";
// The key of the handle pods: it writes files under raw/ and cannot read, list or delete them. An upload under an existing name makes a new version, so the lifecycle rule keeps hidden versions for 7 days.
const rawSecretFile = "kubernetes/apps/hydra/tape/b2-raw.secret.yaml";

export function createMediaBucket() {
  const bucket = new b2.Bucket("media", {
    bucketName: "hydra-media",
    bucketType: "allPrivate",
    lifecycleRules: [
      // Clips for a review: a file is hidden after 30 days and deleted a day later. Nothing else in the bucket expires.
      {
        fileNamePrefix: "cut-review/",
        daysFromUploadingToHiding: 30,
        daysFromHidingToDeleting: 1,
      },
      // Raw parts of a recording: the encode Job and the purge delete them. This only catches what they miss. A failed encode keeps its parts for a retry, so the time is long.
      {
        fileNamePrefix: "raw/",
        daysFromUploadingToHiding: 30,
        daysFromHidingToDeleting: 7,
      },
    ],
  });

  const key = new b2.ApplicationKey("media", {
    keyName: "media",
    capabilities: [
      "listBuckets",
      "listFiles",
      "readFiles",
      "writeFiles",
      "deleteFiles",
    ],
    bucketIds: [bucket.bucketId],
  });

  const rawKey = new b2.ApplicationKey("raw", {
    keyName: "raw",
    capabilities: ["writeFiles"],
    bucketIds: [bucket.bucketId],
    namePrefix: "raw/",
  });

  const account = b2.getAccountInfoOutput();

  const writeSecretFile = (
    id: string,
    name: string,
    file: string,
    k: b2.ApplicationKey,
  ) => {
    const manifest = pulumi
      .all([
        account.s3ApiUrl,
        bucket.bucketName,
        k.applicationKeyId,
        k.applicationKey,
      ])
      .apply(([endpoint, bucketName, keyId, secret]) =>
        JSON.stringify({
          apiVersion: "v1",
          kind: "Secret",
          metadata: { name },
          type: "Opaque",
          stringData: {
            AWS_ENDPOINT_URL: endpoint,
            AWS_REGION: new URL(endpoint).hostname.split(".")[1],
            AWS_ACCESS_KEY_ID: keyId,
            AWS_SECRET_ACCESS_KEY: secret,
            BUCKET: bucketName,
          },
        }),
      );

    // Runs again only when the key changes. The plain text goes through stdin, never to disk.
    // No delete command: a replaced key would delete the file of its new self.
    // An update re-runs create. sops draws new nonces on each write, so the script keeps the file when the decrypted content is equal (needs jq and the age key).
    new command.local.Command(id, {
      dir: join(__dirname, ".."),
      stdin: pulumi.secret(manifest),
      create: `set -e; plain=$(cat); old=$(sops -d --output-type json ${file} 2>/dev/null | jq -S . || true); new=$(printf '%s' "$plain" | jq -S .); [ "$old" = "$new" ] && exit 0; printf '%s' "$plain" | sops --encrypt --input-type yaml --output-type yaml --filename-override ${file} /dev/stdin > ${file}.tmp; mv ${file}.tmp ${file}`,
      triggers: [k.applicationKeyId],
    });
  };

  writeSecretFile("tape-b2-secret-file", "tape-b2", secretFile, key);
  writeSecretFile(
    "tape-b2-raw-secret-file",
    "tape-b2-raw",
    rawSecretFile,
    rawKey,
  );

  return { bucketName: bucket.bucketName, endpoint: account.s3ApiUrl };
}
