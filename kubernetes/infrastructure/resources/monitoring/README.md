# Monitoring

- `prometheus/` deploys the standalone Prometheus chart (metrics collection, kube-state-metrics, node-exporter).
- `grafana/` deploys Grafana with provisioned datasources for Prometheus and Loki.
- `loki/` deploys Loki in single-binary mode (log aggregation).
- `alloy/` deploys Grafana Alloy as a log collector (pod logs + cluster events) forwarding to Loki.
- `metrics-server/` provides the Kubernetes metrics API (`kubectl top`).

## Hubble flows

- L7 flows contain full `Cookie` and `Authorization` values and URL query strings. The ring buffer in memory is fine for that, but never export flows unredacted to Loki. `hubble.redact` in `pulumi/cilium-values.yaml` is a header allowlist: add to it on purpose, and never change it to a denylist.
- Cilium Gateway API is Envoy in host-network mode. Envoy ends the client connection, so L3/L4 flows show `reserved:ingress` and never the client. The client IP is in `IP.source` on the L7 flows (`http-request`, `http-response`) only. The two rows of one request cannot be matched by port. `hubble observe --protocol http` is the clean access log.
- `hubble.metrics` httpV2 leaves out `source_ip` on purpose (cardinality). Prometheus has no client IPs.
- `hubble.export.static` writes L7 flows to the stdout of the agent. Alloy tails that, so Loki holds the durable access log. The ring buffer holds only about 35 s. `filePath: stdout` is a literal value: a real path would write a file that Alloy cannot see.

```logql
{container="cilium-agent"} |= "\"REQUEST\"" | json
  | line_format "{{.flow_IP_source}} -> {{.flow_destination_namespace}}/{{.flow_destination_pod_name}} {{.flow_l7_http_method}} {{.flow_l7_http_url}}"
```

## Loki

Check a change of the Loki config before you push: render the chart with `helm template`, then run `loki -verify-config` on the rendered `config.yaml` in Docker. With `deploymentMode: Monolithic` the compactor runs in the process. The top-level `compactor.replicas: 0` does not turn it off.

## Prometheus

- The memory of Prometheus follows the number of active series, not the retention. Per-IP labels in the Hubble `httpV2` metrics and `port-distribution` were about 90k series. They are trimmed in `pulumi/cilium-values.yaml`.
- A scrape annotation (`prometheus.io/port`) on a Service must name the container port, not the Service port. The job `kubernetes-service-endpoints-by-port-name` (`prometheus/values.yaml`) uses the `endpointslice` role.

## Grafana dashboards

Each dashboard is a `GrafanaDashboard` resource in `grafana/`. The grafana-operator (`controllers/grafana-operator`) pushes it to the Grafana of the Helm chart, which a `Grafana` resource with `spec.external` names. Delete the file and the dashboard goes. Datasources stay in `grafana/values.yaml`.

- From grafana.com: set `grafanaCom.id` and `revision`, and map each `DS_*` input of the JSON to a datasource name in `datasources`. Check first that `https://grafana.com/api/dashboards/<id>/revisions/<rev>/download` returns 200.
- Own dashboard: build it in the UI, export the JSON, and put it in `spec.json` of a new `GrafanaDashboard`. A change in the UI is lost at the next sync of the operator.
- Change an existing dashboard with a small script, not by hand: parse `spec.json` (the JSON sits 4 spaces deep under `json: |`), change it, write it back with `JSON.stringify(d, null, 2)`, and assert unique panel `id`s and no overlapping `gridPos`. After a merge of two branches that both add panels, run the same check: two branches placed panels at the same `y` once.
- The operator watches only the `monitoring` namespace.
- `cluster-overview` has a `Namespace` variable (multi-select, default All). It narrows the namespaced panels: the row Traffic, volumes and pod memory and CPU. The node panels and the committed requests and limits stay cluster-wide on purpose. A new panel with a `namespace` label takes `namespace=~"$namespace"`.
- Do not judge pod memory by `container_memory_working_set_bytes`. A database fills the page cache up to its limit, and the kernel moves cache pages between active and inactive, so the working set jumps by hundreds of MiB without any change in use. The panel shows `container_memory_rss + container_memory_mapped_file` (memory that the kernel cannot take back; mapped file stands in for shared buffers) next to the PSI panel. A pod that maps large files shows a little too high.
- The row Traffic reads the metrics of the Cilium Gateway Envoy (`envoy_cluster_upstream_*`). The cluster name is `<gateway>/<namespace>_<service>_<port>`, so a panel filters by namespace with a regex on `envoy_cluster_name`. Only requests that pass the gateway count: calls inside the cluster do not.

### Admin password

Grafana keeps its database on a volume, and it reads the `grafana-admin` secret only when it creates a new database. A changed secret alone does not change the password, and the operator then fails to log in. To rotate it, change the secret and set the same password in Grafana:

1. Edit `grafana/grafana-admin.yaml` with `sops edit`, and push.
2. Run `kubectl exec -n monitoring deploy/grafana --context=admin@hydra -- grafana cli admin reset-admin-password "<new password>"`.

A service account token stays valid through this. It is a separate credential in the same database.

## Metrics without a Service

The controller and the listener pods of ARC have no Service. They carry `prometheus.io/scrape` and `prometheus.io/port` annotations, which the `kubernetes-pods` job reads. The Tailscale proxies get a `<proxy>-metrics` Service from `metrics.enable` in the ProxyClass.

## Alerts

All alerts go through the Prometheus Alertmanager, which mails with the `grafana-smtp` secret. Grafana has no alert rules. Prometheus holds the alert state. Flux events are not used: they carry no end time, so the alert expired and fired again at every reconcile.

- Metric rules: `serverFiles` in `prometheus/values.yaml`, one group per topic (flux, workloads, nodes, monitoring, storage, certificates, network, one group per app). To alert on a new app, add a group there.
- Log rules: `loki/configMap-loki-rules.yaml`. The Loki ruler evaluates them and sends to the same Alertmanager.
- Each rule names the object with its namespace in `summary` and gives the first action in `description`. A label that would change the alert identity (for example a Flux `reason`) is read with `query` in the annotation instead of the `by` clause, so a change of it does not reset the `for` timer. The PV rule joins `kube_persistentvolume_claim_ref` to name the deleted PVC.
- Alerts with a name that matches `Fcp.*` or `ContainerOOMKilled` go to the receiver `email-firing-only` (`alertmanager.config.route.routes` in `prometheus/values.yaml`): one mail when the alert fires, no resolved mail. All other alerts keep the resolved mail. To move another alert to this receiver, widen the `alertname` matcher.
- `ContainerMemoryPressure` alerts when a container waits for memory more than 5 % of the time for 10 minutes (kernel PSI, `container_pressure_memory_waiting_seconds_total`). The 7-day peak of every pod was 0.5 %. The `pod` label alone is not unique: group by `namespace` too, because every database is called `postgres-0`.
- `GatewayUpstream5xx` (per app) and `GatewayEdge5xx` (whole HTTPS listener) alert on a 5xx share above 5 % with at least 3 errors in 10 minutes. The error count is needed because an app gets about 100 requests a day. The edge alert stays silent while the upstream alert fires. Port 80 of the node IPs gets scans (`/.env`, `wp-config.php`) that Envoy answers with 404 itself. They count in `listener-insecure` only and no alert reads them.
- Nothing alerts when the cluster or the Alertmanager is down. That needs an external dead-man's switch.
- Alertmanager has no authentication. A NetworkPolicy admits only the Prometheus server and the Loki ruler on `:9093`. Add any new sender there.
- An alert sends one mail, then a reminder every 24 hours, then one mail when it resolves. Each alert is its own mail.
- A Flux resource that waits on a failed dependency does not alert. The dependency does.
- `kube_job_status_failed` keeps old failed Jobs. A Job rule must ignore a Job that succeeded later or is older than a day (see `FcpJobFailed`).
- The chart default `extraFlags` holds `web.enable-lifecycle`. Our override must keep it, or the reload sidecar gets 403 and a change of a rule needs a pod restart.
- Check a change of a rule before you push: render the chart with `helm template` and run `promtool check rules` on the rendered `alerting_rules.yml` in Docker. A wrong key (`serverFiles` is top-level, not under `server:`) renders an empty `{}` without an error. After the rollout, `/api/v1/rules` of Prometheus must list the rule.
- Test the path with a throwaway Kustomization (`interval: 1m`, `path: ./does-not-exist`, `prune: false`). The alert fires after about 5 minutes. Delete the Kustomization afterwards: the resolved mail follows within about 2 minutes. The counter `alertmanager_notifications_total{integration="email"}` on `:9093/metrics` rises by one per mail. Use `kubectl port-forward` for this call: the API-server proxy can time out because of the NetworkPolicy.

## Prometheus hardening

- Prometheus has no authentication. `networkPolicy-prometheus.yaml` admits only Grafana on `:9090`, because `web.enable-lifecycle` exposes `/-/quit`. The remote-write receiver is off: nothing pushes metrics to Prometheus. Add any new client there. The chart's own `networkPolicy.enabled` allows `:9090` from every source, so it is not used.
- The policy blocks `kubectl get --raw .../services/prometheus-server:80/proxy/...` (the API server is not an allowed client). Use `kubectl port-forward` instead.
- The server and the reload sidecar run with a read-only root filesystem and no capabilities. Only `/data` is writable. A new flag or feature that writes elsewhere needs its own `emptyDir`.
- The Alertmanager chart sets the same restrictions by default.
