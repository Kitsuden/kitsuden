# What agents are doing, live

The panel, or a kon's admin view, can watch agents work without polling: one realtime channel,
`agents:activity`, announces runs, proposals and blocked writes as they happen. It carries ids and
statuses only. To see more, re-read over REST, which applies your permissions.

```js
const ws = new WebSocket(`${api.replace(/^http/, "ws")}/api/realtime`); // the session cookie goes along
ws.onopen = () => ws.send(JSON.stringify({ type: "subscribe", channel: "agents:activity" }));
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.type === "message" && msg.channel === "agents:activity") refresh(msg.data.agentId);
};
```

## Who may listen

| Socket                    | Subscribe | Receives                                                        |
| ------------------------- | --------- | --------------------------------------------------------------- |
| admin                     | yes       | every event                                                     |
| editor                    | yes       | `run.*` and `proposal.*`                                        |
| any other role, anonymous | no        |                                                                 |
| an agent                  | no        | sockets open with a person's session, never an agent credential |

The session is re-read on subscribe and every minute: a demoted or signed-out account stops
receiving within that minute. A kon cannot open this channel for anyone: it is not under `kon:`.

## Events

Every event has `v: 1`, `type`, `at` (ISO time) and `agentId`.

| `type`             | Also                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `run.started`      | `runId`                                                                                  |
| `run.finished`     | `runId`, `status: "success"`, `durationMs` (or `null`)                                   |
| `run.failed`       | `runId`, `status: "error" \| "cancelled"`, `durationMs` (or `null`)                      |
| `proposal.created` | `proposalId`, `status: "pending"`, `kon` and `operationId` (or `null`)                   |
| `proposal.decided` | `proposalId`, `status: "executing" \| "executed" \| "failed" \| "rejected" \| "expired"` |
| `write.blocked`    | `count`, `op: "update" \| "delete"`, `kon` (or `null`). Admins only                      |

A run is a row of `agent_traces`. `GET /api/runs` lists server actions (`action_executions`), which
belong to no agent and are not on this channel.

`write.blocked` is a write by id from an agent that the owner filter or RLS set aside (the "glass
box", `engine/src/glass-box.ts`): the agent got a 404, the row exists and is not its. A row that
does not exist is not a block.

## What is never sent

Proposal body, diff, reason, path, decision comment and decider; run name, input, output, tokens,
cost, error message and metadata; prompts, scopes and key ids; table names and row ids of blocked
writes; user ids. The API rebuilds every event from the fixed list above and drops one with any
field out of shape (`toAgentActivity`, `lib/agent-activity.ts`).

## How it works

- Runs and proposals: triggers on `agent_traces` and `agent_proposals` (migration 0102) send
  `pg_notify('kitsuden_agent_activity', …)` when the status changes. Postgres delivers a NOTIFY at
  commit, so a proposal created in a request that rolled back is never announced.
- Blocked writes: the end of an agent's request with blocks sends the same NOTIFY
  (`agentActivityBlocks`). It works with request traces on or off.
- Every API process listens on its own connection (`lib/postgres-listen.ts`, `DATABASE_LISTEN_URL`
  behind PgBouncer) and delivers to its own sockets: each replica gets each event once.
- Without Postgres (pg-mem, lite mode) there is no channel; poll the REST routes.

A notification can be lost (a reconnect, an outage). Treat an event as "something changed for this
agent", re-read, and poll now and then anyway.

Tests: `tests/unit/agent-activity.test.ts` (who may listen, what is dropped),
`apps/api/src/tests/agent-activity-notify.test.ts` (the triggers on real Postgres).
