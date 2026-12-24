# Docker Compose Resource Sizing Guide

This guide documents the memory (`mem_limit`) and CPU (`cpus`) limits assigned to each service in `docker-compose.yml` and `docker-compose.staging.yml`, the rationale behind each value, the usage assumptions they are based on, and how to tune them for larger or smaller hosts.

## Why limits matter

Without limits, a single runaway service (for example, an indexer stuck in a retry loop or a backend leaking memory) can consume all available host memory or CPU and starve — or OOM-kill — every other container on the host. Setting explicit `mem_limit` and `cpus` per service guarantees that:

- Each service has a hard ceiling on memory, so the kernel OOM killer targets the offending container rather than a healthy neighbour.
- CPU contention is bounded, keeping latency-sensitive services responsive.
- Capacity planning is predictable: the sum of all limits fits within the host's resources with headroom for the OS and Docker daemon.

## Sizing assumptions

The values below assume a **reference host** of:

- **4 vCPU**
- **8 GiB RAM**
- SSD-backed storage
- Linux kernel with cgroup v2 and Docker Compose v2 (`mem_limit` / `cpus` are honoured natively)

Measured usage assumptions (typical steady state, observed under normal indexing load):

| Workload | Typical RSS | Peak RSS | Typical CPU |
| --- | --- | --- | --- |
| Indexer (per instance) | 250–400 MiB | ~700 MiB | 0.2–0.6 cores |
| Backend API | 150–300 MiB | ~500 MiB | 0.1–0.4 cores |
| Worker / queue consumer | 100–250 MiB | ~400 MiB | 0.1–0.3 cores |
| Database | 300–600 MiB | ~1 GiB | 0.2–0.5 cores |
| Cache | 50–150 MiB | ~256 MiB | < 0.1 cores |
| Reverse proxy | 20–50 MiB | ~128 MiB | < 0.1 cores |

Limits are set at roughly **1.5–2× peak observed usage** to absorb bursts (re-indexing, backfills, GC pauses) without triggering OOM kills, while still leaving headroom on the reference host.

## Limits per service

### `docker-compose.yml` (development / single-host)

| Service | `mem_limit` | `cpus` | Rationale |
| --- | --- | --- | --- |
| `indexer` | `1g` | `1.0` | Heaviest service; bursts during backfills and re-indexing. 1 GiB covers ~2× peak RSS; 1 core prevents it from monopolising the host during catch-up. |
| `backend` | `768m` | `0.75` | API server with moderate memory footprint; 768 MiB absorbs request bursts and connection pools. |
| `worker` | `512m` | `0.5` | Background job consumer; lower priority than the API, so capped at half a core. |
| `db` | `1g` | `1.0` | Database needs headroom for query buffers and connections; 1 GiB keeps it stable under concurrent load. |
| `cache` | `256m` | `0.25` | In-memory cache; small and predictable. 256 MiB is ample for the configured maxmemory. |
| `proxy` | `128m` | `0.25` | Reverse proxy is lightweight; 128 MiB and a quarter core are generous. |

**Total committed on the reference host:** ~3.6 GiB memory, ~3.75 vCPU — leaving ~4.4 GiB and ~0.25 vCPU for the OS, Docker daemon, and burst headroom.

### `docker-compose.staging.yml` (staging)

Staging mirrors production topology with slightly tighter limits to surface resource issues early:

| Service | `mem_limit` | `cpus` | Rationale |
| --- | --- | --- | --- |
| `indexer` | `1g` | `1.0` | Same as dev; staging exercises realistic indexing volumes. |
| `backend` | `768m` | `0.75` | Matches dev to keep behaviour comparable. |
| `worker` | `512m` | `0.5` | Matches dev. |
| `db` | `1g` | `1.0` | Matches dev; staging data volume is smaller but query patterns are similar. |
| `cache` | `256m` | `0.25` | Matches dev. |
| `proxy` | `128m` | `0.25` | Matches dev. |

## Tuning for larger or smaller hosts

### Scaling up (e.g. 8 vCPU / 16 GiB or more)

- Increase `indexer` first: `mem_limit: 2g`, `cpus: 2.0`. Indexing is the primary bottleneck on larger datasets.
- Increase `db` to `mem_limit: 2g`, `cpus: 1.5` if query latency degrades under load.
- Scale `backend` to `mem_limit: 1g`, `cpus: 1.0` for higher request throughput.
- Keep `cache`, `proxy`, and `worker` unchanged unless metrics show pressure.

### Scaling down (e.g. 2 vCPU / 4 GiB)

- Reduce `indexer` to `mem_limit: 768m`, `cpus: 0.75`.
- Reduce `db` to `mem_limit: 768m`, `cpus: 0.75`.
- Reduce `backend` to `mem_limit: 512m`, `cpus: 0.5`.
- Reduce `worker` to `mem_limit: 384m`, `cpus: 0.25`.
- Keep `cache` at `256m` and `proxy` at `128m` — below these, services become unstable.
- Verify the sum of limits plus ~1 GiB OS overhead fits within host RAM.

### General guidance

1. **Never set the sum of `mem_limit` values above ~85% of host RAM.** The remainder is reserved for the OS, Docker daemon, and page cache.
2. **Never set the sum of `cpus` above the host's vCPU count.** Oversubscription is allowed by the scheduler but degrades tail latency.
3. **Tune from measurements, not guesses.** Use `docker stats` or cAdvisor to observe actual RSS and CPU over at least one full indexing cycle before changing limits.
4. **Change one service at a time** and watch for OOM kills (`docker inspect --format '{{.State.OOMKilled}}' <container>`) and CPU throttling (`docker stats`).
5. **Keep dev and staging in sync** unless a deliberate difference is documented here.

## Verifying limits are applied

```bash
# Show configured limits for all services
docker compose config | grep -E 'mem_limit|cpus|^  [a-z]'

# Show live usage against limits
docker stats --no-stream

# Check whether a container was OOM-killed
docker inspect --format '{{.Name}}: OOMKilled={{.State.OOMKilled}}' $(docker compose ps -q)
```

If a service is repeatedly OOM-killed, raise its `mem_limit` (and document the change here) rather than removing the limit — removing it reintroduces the risk of one service starving the others.