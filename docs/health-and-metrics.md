# Operating states and metrics

This page describes what the health routes, the separate operating states and
the optional metrics mean, and how to connect an external monitoring system.
Latex Renderer keeps no history of these values and sends them nowhere.

## Which route to use

| Purpose | Source | Access |
| --- | --- | --- |
| Is a service process alive? | loopback `/health` of each service | This host |
| Does the service answer? | `/health` | Public |
| Can the service render? | `/health/rendering` (`503` if not), `rendering` in the `/health/status` response (always `200`) | Public |
| Which part is idle, waiting or broken? | `/health/components` on the status socket, `health` in `GET /admin/api/v1/system/status`, the System page | Administrators |
| Values for a monitoring system | `/metrics` on the status socket | Administrators of this host |

The response format and status codes of the existing health routes have not
changed. A shortage of memory, storage or pressure headroom postpones renders.
It never makes a liveness or rendering check fail and never restarts a service.

The status socket is `/run/latex-renderer-status/status.sock`. It answers
`/health/components` and `/metrics` only for root and for the application
account, and only when the request did not pass a proxy. Everyone else receives
`404`, as for an unknown path. The managed ingress forwards only the four
public health paths. Do not add the other two to a proxy.

```sh
sudo curl --silent --unix-socket /run/latex-renderer-status/status.sock \
  http://localhost/health/components
n624-latex admin system status --json
```

Reading a state starts no service, uses no Docker command and measures nothing.
It reads the service manager's state, the last records of the Worker, a few
indexed counts in SQLite and the free space of the data volume.
`n624-latex admin system status` and the System page use the Admin API, which
starts on access. Use the status socket for periodic monitoring.

## Operating states

| Field | Values | Meaning |
| --- | --- | --- |
| `api`, `authentication`, `gateway` | `running`, `idle`, `starting`, `stopped`, `failed`, `unavailable`, `unknown` | Renderer API, Admin API and, on Standalone, the Gateway. `idle` is the normal stop: the next request starts the service. `stopped` means that nothing would start it |
| `worker` | the same, `paused`, `draining` | `reason` is `activation_wait` (work is queued but the Worker is not running yet), `health_outdated` (the process runs without a current record) or `status_unreadable` |
| `docker` | `ready`, `failed`, `unverified` | Result of the Worker's last use of Docker, with `checkedAt`. `unverified` while the Worker is stopped |
| `jobIntake` | `accepting`, `blocked`, `unavailable`, `unknown` | Whether new Jobs are accepted. `reasons`: `maintenance`, `resource_shortage` ([automatic limit](runtime-resource-and-oauth-recovery.md#長い資源不足で新規受付を制限する)), `queue_full`, `storage_low`, `configuration` |
| `renderStart` | see below | Whether a queued render can start |
| `metrics` | `enabled`, `access` | Whether this host provides metrics |

`renderStart` separates a wait from a fault:

- `ready`: the last current measurement met every condition.
- `waiting`: host resources are short. The render starts by itself later.
  `reasons` lists every unmet [start condition](runtime-resource-and-oauth-recovery.md#ホストの資源が不足した場合).
- `blocked`: a setting requires more memory than the host has. Waiting does not
  help. Change the setting.
- `held`: the Worker is paused or draining.
- `busy`: a render is running. The Worker measures again afterwards.
- `idle`: nothing is queued and there is no current measurement.
- `unavailable`: `worker_unavailable`, `docker_unavailable` or `output_unavailable`.
- `unknown`: Jobs are queued without a current measurement
  (`measurement_outdated`), or the state could not be read (`status_unreadable`).

`unknown` and `unverified` mean that there is no current evidence. They are not
a fault and not a success. A limit that applies to one user or service account
is not part of these states. Accept further states and reasons in a client.

## Metrics

The output is off by default. While it is off, `/metrics` answers `404` and the
Worker collects no counters. Turn it on with a reviewed settings change. Applying
it restarts the Worker:

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
```

This stores `RENDERER_METRICS_ENABLED=true` in `renderer.env`. The format is the
Prometheus text format 0.0.4.

| Metric | Type and labels | Meaning |
| --- | --- | --- |
| `renderer_metrics_source_current` | gauge, `source`: `database`, `resources`, `worker` | 1 when the source has current values. With 0, its metrics are absent |
| `renderer_queued_jobs`, `renderer_running_jobs` | gauge | Render Jobs of this installation |
| `renderer_memory_psi_ratio`, `renderer_io_psi_ratio` | gauge | Host PSI `full avg10` from 0 to 1 |
| `renderer_available_memory_bytes` | gauge | `MemAvailable` of the host |
| `renderer_available_storage_bytes` | gauge, `volume`: `data`, `docker` | Free space for the services. `docker` only on a separate file system |
| `renderer_admission_blocked` | gauge, `reason`: the six start conditions | 1 while a condition holds back new renders |
| `renderer_resource_measured_timestamp_seconds` | gauge | Time of the measurement behind the resource values |
| `renderer_worker_start_time_seconds` | gauge | Start of the Worker process |
| `renderer_resource_wait_seconds_total` | counter | Time in which render Jobs were queued and none could start because of host resources. Several waiting Jobs count once |
| `renderer_oom_total` | counter | Render containers in which the kernel reported at least one OOM kill |
| `renderer_job_duration_seconds` | histogram, `result`: `succeeded`, `failed`, `timeout`, `canceled`, `rejected` | Processing time in the Worker without the time in the queue. Each finished attempt counts |

- Resource values describe the host, or in a container such as LXC the part
  that the guest sees. The counters describe one Worker process.
- Counters start at zero whenever the Worker starts, also after a normal idle
  stop. Use `rate()` or `increase()`. Work between the last scrape and a stop
  can be missing, so do not use the counters for accounting.
- Resource values are omitted 90 seconds after the measurement and Worker
  counters 30 seconds after the last heartbeat. The Worker measures only while
  it is running and has a reason to, not during a long render. Gaps are normal.
- A value that is missing, outdated or unsupported has no sample. It is never
  reported as 0. `renderer_oom_total` appears after the first render container
  whose cgroup v2 counter was readable. An exit code alone is not counted.
  Containers for previews and PDF inspection are not included.
- Labels contain only the listed values. No user, Job, document, path or
  address appears. The response is about 7 KiB and does not grow with the
  number of Jobs or users.

### Connect Prometheus

Prometheus does not scrape Unix sockets. On a host with the Prometheus
node exporter, write the values for its textfile collector. Run this as root,
for example every minute from a systemd timer, and adapt the directory to your
node exporter:

```sh
#!/bin/sh
set -eu
directory=/var/lib/prometheus/node-exporter
temporary=$(mktemp "$directory/.latex-renderer.XXXXXX")
trap 'rm -f "$temporary"' EXIT
curl --silent --show-error --fail --max-time 5 \
  --unix-socket /run/latex-renderer-status/status.sock \
  --output "$temporary" http://localhost/metrics
chmod 0644 "$temporary"
mv "$temporary" "$directory/latex-renderer.prom"
```

If the script fails, the previous file stays. Alert on
`node_textfile_mtime_seconds` to notice this. Protect the node exporter as
before: it decides who can read the values.

A few useful conditions:

```promql
# Renders have been waiting for host resources for most of the last 15 minutes
increase(renderer_resource_wait_seconds_total[15m]) > 600
# Work is queued but the Worker reports nothing
renderer_queued_jobs > 0 and on(instance) renderer_metrics_source_current{source="worker"} == 0
```

### Cost and limits

Each request to the status socket starts one short process. The service
manager limits it to 32 MiB of memory and 8 seconds, and to 16 connections at a
time. A test with a local database of 100,100 Jobs, of which 100 were queued,
gave these figures (Python 3.13, 4 cores, other load on the host, 20 runs each):

| Request | CPU time, median | Peak memory | Response |
| --- | ---: | ---: | ---: |
| `/health` | 60 ms | 16.4 MiB | 0.2 KiB |
| `/metrics` | 57 ms | 17.1 MiB | 6.3 KiB |
| `/health/components` | 71 ms | 17.1 MiB | 0.5 KiB |

Almost all of the time is the start of the process. At one request a minute,
this is about 0.1% of one core. The test replaced the service manager's query
with a fixed answer and did not include `curl` or the node exporter. The cost on
small hosts and under memory pressure has not been measured. Start with one
request a minute.
