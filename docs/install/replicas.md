# Several API replicas

One API process is the default install, and it is complete. This page is for running
several replicas of the API behind a load balancer: what they share, what to set, and
what is still per replica.

## What already works on N replicas

- **The queue** is a Postgres outbox claimed with `FOR UPDATE SKIP LOCKED`, so each job
  runs on one replica. A job a replica held when it died comes back when its lease
  expires.
- **Cron actions, kon schedules and content releases** claim each tick in Postgres
  (`kitsuden_schedule_claim`), so a tick runs on one replica. A cron action edited
  through one replica is announced on the bus and the others reload it. Every replica
  also reconciles its jobs with the actions table every minute.
- **Kon workers** (`defineKon({ workers })`) run on one replica at a time, which holds an
  advisory lock.
- **Realtime messages** reach every replica, through Valkey or through Postgres
  `LISTEN/NOTIFY` without it.
- **The OAuth refresh of connections** runs on the replica that claims each five-minute
  window. Two replicas refreshing at once lost the connection with providers that rotate
  refresh tokens.
- **Migrations** take one advisory lock, both at startup and when a kon is turned on
  from the panel.

## What to set

```bash
# .env of every replica
KITSUDEN_CLOUD=true            # startup refuses the settings below that only work for one
VALKEY_URL=redis://:<password>@valkey:6379
DEFAULT_STORAGE_PROVIDER=s3    # or minio; for Cloudflare R2: s3 + S3_PUBLIC_URL_STYLE=domain
S3_ENDPOINT=…  S3_BUCKET=…  S3_ACCESS_KEY=…  S3_SECRET_KEY=…  S3_PUBLIC_URL=…
KITSUDEN_SETUP_TOKEN=<openssl rand -base64 32>   # only until the first administrator exists
```

`KITSUDEN_CLOUD=true` makes startup refuse three states:

- **No Valkey.** The rate limit would count per replica, so a client gets N times its
  quota. The cache and the DPoP replay store would also be per process, so a proof used
  on one replica would be accepted on another.
- **Local storage.** A file uploaded through one replica would only be on that
  replica's disk.
- **An unknown `DEFAULT_STORAGE_PROVIDER`.** Before this change, a value such as `r2`
  meant local disk without a word.

Without `KITSUDEN_CLOUD`, production starts with these settings and prints a warning.

### Migrations: one job, then the replicas

With several replicas on the default `KITSUDEN_MIGRATE=auto`, each container would create
roles and grant privileges at the same time. Run the database preparation once, then
start the replicas without it:

```bash
# A Kubernetes Job, an init container or `docker compose run`, with DATABASE_ADMIN_URL:
KITSUDEN_MIGRATE=only    # steps 1-5 of docker/start-with-check.sh, then exit 0
# Every replica, without DATABASE_ADMIN_URL:
KITSUDEN_MIGRATE=skip    # straight to the API
```

### Health checks and rolling updates

| Endpoint | Use it for | Answers 503 when                                                                  |
| -------- | ---------- | --------------------------------------------------------------------------------- |
| `/live`  | liveness   | never (the process answers)                                                       |
| `/ready` | readiness  | the database is down; with `KITSUDEN_CLOUD=true`, also Valkey; and while draining |

On SIGTERM a replica leaves in this order:

1. It drains: `/ready` answers 503, so the balancer takes the replica out.
2. After `KITSUDEN_DRAIN_MS` (5 s by default with `KITSUDEN_CLOUD=true`, 0 otherwise),
   the HTTP server stops accepting connections and lets the requests in flight finish.
3. The timers stop: cron, kon schedules and sweeps.
4. The workers and the queue finish what they hold, and the process exits.

`KITSUDEN_SHUTDOWN_TIMEOUT_MS` (30 s by default) is the hard limit: past it, the process
exits anyway. Give the orchestrator a grace period longer than both values.

### PgBouncer

Session advisory locks need a session. They are used by the migrations and the kon
workers. Behind PgBouncer in transaction mode, point `DATABASE_LOCK_URL` (or
`DATABASE_LISTEN_URL`, which `LISTEN` already needs) at Postgres directly. See
[pgbouncer.md](pgbouncer.md).

## Still per replica

These are known, and none of them loses data:

- **MCP sessions** (`/api/mcp`, Streamable HTTP) are kept in the memory of the replica
  that opened them. Route `/api/mcp` with sticky sessions, for example by the
  `Mcp-Session-Id` header or by a cookie.
- **Realtime kon rooms and presence** are per process ([kons/realtime.md](../kons/realtime.md)).
- **WebSockets** need the Bun server; the Node entry answers 501.
- **The GraphQL and OpenAPI caches** are rebuilt on the replica that turned a kon on.
  The others see the change within the 10 s activation TTL.
- **Realtime messages over about 7.9 KB**, without Valkey, only reach the replica that
  sent them. `KITSUDEN_CLOUD=true` requires Valkey, which has no such limit.
- **Database failover** is manual: see [high-availability.md](high-availability.md).
  The API reconnects to whatever `DATABASE_URL` points at.
