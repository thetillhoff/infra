import { machine } from "@pulumiverse/talos";
import * as tailscale from "@pulumi/tailscale";
import * as cloudflare from "@pulumi/cloudflare";
import * as hcloud from "@pulumi/hcloud";
import * as pulumi from "@pulumi/pulumi";
import { readFileSync } from "fs";
import { join } from "path";

import { HcloudTalosNodegroups } from "./hcloud-talos-nodegroup-component/nodegroups";
import { HcloudTalosCluster } from "./hcloud-talos-cluster-component";
import { Dns } from "./dns";
import { createTapeRecordingsBucket } from "./tape-recordings-bucket";

const domain = "thetillhoff.de";
const k8sClusterName = "hydra";
const cloudflareZoneId = "94d9f474ce48a61513a68744b663f5e5";
const enableM365Dns = true;
const enableGoogleSiteVerification =
  "2HI_U5cyyFCcB2OlrH1Ir1BahesDBofU35pVikOQQvg";
const enableBlueskyVerification = "did:plc:yfywvq4oa4bx5gtd2fk3uenw";
const versions = {
  kubernetes: "v1.36.5", // From https://kubernetes.io/releases/
  cilium: "1.20.5", // From https://github.com/cilium/cilium/releases
  gatewayApiCrds: "v1.7.0", // From https://github.com/kubernetes-sigs/gateway-api/releases
  fluxOperator: "0.64.1", // From https://github.com/controlplaneio-fluxcd/flux-operator/releases
};
const clusterDnsNames = [
  `${domain}`,
  `link.${domain}`,
  `analytics.${domain}`,
  `webscan.${domain}`,
  `wedding.${domain}`,
  `cloud.${domain}`, // federated-cloud-platform public marketplace
  `rahoff.${domain}`,
  // "logs.thetillhoff.de",
];

const k8sClusterEndpointDomain = `${k8sClusterName}.k8s.${domain}`;

// Proxied (orange-cloud) through Cloudflare's edge, unlike every other clusterDnsNames
// entry: gets Cloudflare's rate limiting (see the http_ratelimit Ruleset below) and WAF.
// Never add the k8s API endpoint here - Cloudflare proxying only speaks HTTP(S), and
// port 6443 isn't that.
const cloudflareProxiedDnsNames = [`cloud.${domain}`, `rahoff.${domain}`];

new Dns(
  "dns",
  {
    domain: domain,
    cloudflareZoneId: cloudflareZoneId,
    m365Dns: enableM365Dns,
    googleSiteVerification: enableGoogleSiteVerification,
    blueskyVerification: enableBlueskyVerification,
  },
  {},
);

// Cloudflare must reach the origin over HTTPS and verify the certificate of the
// origin. Every proxied hostname redirects port 80 to port 443 at the Gateway API,
// so an edge that fetches the origin over cleartext HTTP gets that redirect back
// and the browser loops until it gives up. "strict" also refuses an origin whose
// certificate expires, instead of a silent downgrade of the second hop.
// Needs "Zone Settings: Edit" on cloudflare:apiToken.
new cloudflare.ZoneSetting(
  "ssl-mode",
  {
    zoneId: cloudflareZoneId,
    settingId: "ssl",
    value: "strict",
  },
  {},
);

// cloud.<domain> stores the country and city of a search. This resource owns both
// lists of the zone: a transform that is not listed here gets switched off.
new cloudflare.ManagedTransforms(
  "visitor-location-headers",
  {
    zoneId: cloudflareZoneId,
    managedRequestHeaders: [
      { id: "add_visitor_location_headers", enabled: true },
    ],
    managedResponseHeaders: [],
  },
  {},
);

// Rate limit every proxied hostname at Cloudflare's edge with one shared policy:
// no in-cluster rate limiting exists (Cilium Gateway API, no CiliumEnvoyConfig for it).
// Free-plan zones get exactly 1 http_ratelimit rule, so all proxied hostnames share it -
// add a hostname to cloudflareProxiedDnsNames above and it's covered here too.
const rateLimitHostExpression = cloudflareProxiedDnsNames
  .map((h) => `"${h}"`)
  .join(" ");
new cloudflare.Ruleset(
  "cloud-marketplace-rate-limit",
  {
    zoneId: cloudflareZoneId,
    name: "proxied hostnames rate limit",
    description:
      "Block an IP for 10s after 50 requests/10s to a proxied hostname. Static and media files of rahoff do not count.",
    kind: "zone",
    phase: "http_ratelimit",
    rules: [
      {
        description: "Per-IP rate limit for proxied hostnames",
        // A page of rahoff loads dozens of photos and assets: counted, two page loads in a row hit the limit.
        expression: `http.host in {${rateLimitHostExpression}} and not (http.host eq "rahoff.${domain}" and (starts_with(http.request.uri.path, "/static/") or starts_with(http.request.uri.path, "/media/")))`,
        action: "block",
        ratelimit: {
          // cf.colo.id is required by Cloudflare: rate-limit counting happens per edge
          // colocation, so requests to the same IP via different colos count separately.
          characteristics: ["cf.colo.id", "ip.src"],
          period: 10, // free-plan zones are only entitled to a 10s period and matching timeout
          requestsPerPeriod: 50,
          mitigationTimeout: 10,
        },
      },
    ],
  },
  {},
);

// Tailnet ACL — manages the whole tailnet policy (see pulumi/tailscale-acl.hujson).
// pulumi is the source of truth: overwriteExistingContent enforces the hujson on
// every `up` (console edits get reverted) and removes the need to `pulumi import`
// before (re)deploys. retainOnDelete leaves the live policy intact on `destroy`.
// Requires tailscale:oauthClientId/oauthClientSecret (OAuth client, Policy File scope).
new tailscale.Acl(
  "tailnet-acl",
  {
    acl: readFileSync(join(__dirname, "tailscale-acl.hujson"), "utf8"),
    overwriteExistingContent: true,
  },
  { retainOnDelete: true },
);

const talosSecrets = new machine.Secrets("talosSecrets", {});

const nodegroups = new HcloudTalosNodegroups(
  "hcloudTalosNodegroups",
  {
    "hcloud-talos-v1-13-8-controlplane": {
      nodeCount: 3,
      clusterName: k8sClusterName,
      clusterEndpointDomain: k8sClusterEndpointDomain,
      clusterDnsNames: clusterDnsNames,
      talosSecrets: talosSecrets,
      machineType: "controlplane",
      kubernetesVersion: versions.kubernetes,
      configPatches: [
        readFileSync(
          join(
            __dirname,
            "hcloud-talos-nodegroup-component",
            "configPatches",
            "talos-v1-13-8-controlplane-patch.yaml",
          ),
          "utf8",
        ),
      ],

      hcloudLocation: "nbg1",

      hcloudImageId: "416907541",
      // hcloudServerType: "cax21", // arm64
      hcloudServerType: "cx43", // amd64
      cloudflareZoneId: cloudflareZoneId,
      cloudflareProxiedDnsNames: cloudflareProxiedDnsNames,
    },
  },
  {},
);

// Outer layer to the Cilium host firewall (kubernetes/infrastructure/resources/firewall), which
// filters only IPv4: etcd, the kubelet and trustd also listen on the public IPv6 address.
const world = ["0.0.0.0/0", "::/0"];
const nodes = Object.values(nodegroups.nodegroups).flatMap(
  (nodegroup) => nodegroup.nodes,
);
// A node can send IPv6 from any address of its /64, not only from ::1.
const nodeIps = pulumi
  .all([
    nodegroups.ipv4Addresses,
    pulumi.all(nodes.map((node) => node.ipv6Network)),
  ])
  .apply(([ipv4, ipv6Networks]) => [
    ...ipv4.map((ip) => `${ip}/32`),
    ...ipv6Networks,
  ]);
const nodesFirewall = new hcloud.Firewall("nodes", {
  name: `${k8sClusterName}-nodes`,
  rules: [
    ...["80", "443", "6443", "50000"].map((port) => ({
      direction: "in",
      protocol: "tcp",
      port,
      sourceIps: world,
    })),
    { direction: "in", protocol: "icmp", sourceIps: world },
    { direction: "in", protocol: "tcp", port: "any", sourceIps: nodeIps },
    { direction: "in", protocol: "udp", port: "any", sourceIps: nodeIps },
  ],
});
new hcloud.FirewallAttachment("nodes", {
  firewallId: nodesFirewall.id.apply(Number),
  serverIds: nodes.map((node) => node.id.apply(Number)),
});

const primaryControlplaneNodegroupName = "hcloud-talos-v1-13-8-controlplane";

const hcloudTalosCluster = new HcloudTalosCluster(
  "hcloud-talos-cluster",
  {
    clusterNodegroups: nodegroups,
    cloudflareZoneId: cloudflareZoneId,
    clusterEndpointDomain: k8sClusterEndpointDomain,
    talosSecrets: talosSecrets,
    ciliumVersion: versions.cilium,
    gatewayApiCrdsVersion: versions.gatewayApiCrds,
    fluxOperatorVersion: versions.fluxOperator,
    fluxInstanceYaml: readFileSync(
      join(__dirname, "hcloud-talos-cluster-component", "fluxInstance.yaml"),
      "utf8",
    ),
    gitUsername: "git",
  },
  {
    deletedWith: nodegroups,
    dependsOn: [nodegroups, ...nodegroups.dnsTTLWaiters],
  },
);

export const talosconfig =
  nodegroups.nodegroups[primaryControlplaneNodegroupName].talosconfig;
export const kubeconfig = hcloudTalosCluster.kubeconfig;

export const tapeRecordings = createTapeRecordingsBucket();
