import * as pulumi from "@pulumi/pulumi";
import * as b2 from "@pulumi/b2";
import * as command from "@pulumi/command";
import { join } from "path";

// Private Backblaze B2 bucket for the media files of an app, with a key that
// only reaches this bucket. The key goes into a SOPS-encrypted Secret file in the repo:
// commit it and add it to kubernetes/apps/hydra/tape/kustomization.yaml (Flux creates the
// namespace, so Pulumi never writes into the cluster).
const secretFile = "kubernetes/apps/hydra/tape/b2.secret.yaml";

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

  const account = b2.getAccountInfoOutput();

  const manifest = pulumi
    .all([
      account.s3ApiUrl,
      bucket.bucketName,
      key.applicationKeyId,
      key.applicationKey,
    ])
    .apply(([endpoint, bucketName, keyId, secret]) =>
      JSON.stringify({
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "tape-b2" },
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
  new command.local.Command("tape-b2-secret-file", {
    dir: join(__dirname, ".."),
    stdin: pulumi.secret(manifest),
    create: `set -e; sops --encrypt --input-type yaml --output-type yaml --filename-override ${secretFile} /dev/stdin > ${secretFile}.tmp; mv ${secretFile}.tmp ${secretFile}`,
    triggers: [key.applicationKeyId],
  });

  return { bucketName: bucket.bucketName, endpoint: account.s3ApiUrl };
}
