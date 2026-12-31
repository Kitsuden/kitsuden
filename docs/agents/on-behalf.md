# Agents acting for the person who asks

An agent that serves a whole team reads with its own permissions. Whoever asks it
sees, through it, what the agent sees. A run **on behalf of** the person who asks
does not: the rows are that person's, and the operations are only those allowed to
the agent **and** to the person.

A kon starts such a run (`ctx.agents.run({ …, asRequester })`). It never says who the
person is: the core issues a handle to the person of the live request, and the kon
hands it back.

In this version a run on behalf of a person only reads.

## What it needs

| What              | Rule                                                                                                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The person        | An account that exists, with the role `admin` or `editor`.                                                                                                                                    |
| The agent         | The scope `user:on-behalf`, by that exact name. `admin` does not give it, nor does any wildcard.                                                                                              |
| The operation     | A `GET` its kon marks `delegable`, with a `permission` and without `permission.resourceScope`.                                                                                                |
| The toolset       | The operation is in the run's `toolset`, or in the agent's run settings ([toolsets.md](toolsets.md#runs-inside-kitsuden)). Without either, the run has no tools and answers from the message. |
| The agent's grant | One of its **scopes** opens the operation (next section).                                                                                                                                     |

The person and the agent are checked when the run starts and again before each tool,
with the role and the scopes they have at that moment. If the check fails at the start,
`run` throws. If it fails later, that tool is refused and the model is told; it may still
answer from what it had read while it was allowed. Neither case continues as the agent.

## Two passes

Each tool call goes through the gates twice.

1. **As the agent, running nothing.** Its scopes must grant the operation: the
   operation's own scope, a broad one that covers it (`crm:*`), one the operation
   declares, or the `<resource>:<action>` of its policy. The **rule** of the kon's
   policy and its `roles` are not asked about the agent: a rule that says yes to
   everybody grants it nothing here, though the same agent acting as itself would pass.
   The gates of reserved prefixes are asked too. Grants an editor cannot delegate
   (`admin`, `admin:*`, `mcp:admin`, and patterns that cover them) do not count when
   the person is an editor: an agent whose only scope for a kon is `admin` can do
   nothing there for an editor. Give it `<kon>:*` or the scopes of the operations.
2. **As the person, running it.** The gates, the policy, row security and the kon's
   code see that person, as in a request of their own. The agent's grants add nothing:
   a dataset open only to the agent stays closed.

**The agent's denials keep winning in the second pass**: in the kon's policy
(`can()` refuses `<resource>:<action>` when the agent has it denied) and on the rows of
`data_entries` (migration `0106`: with `!datasets:clients:*`, or a denial that covers
`datasets:clients:read`, no entry of that dataset is read, whoever the person is).
The record of the dataset itself, in `data_sets` (its name, its fields), is not covered.

## What such a run does not have

- The core's tools, tool actions and external MCP tools. Only delegable operations.
- Approvals. An operation that would wait for one is refused, not proposed: a proposal
  runs later as the agent. For the same reason `asRequester` with `resume` throws.
- The agent's memory and notes, the answer cache and scoring.
- Earlier turns, except the `history` the kon passes. A session id does not load them,
  and a normal run of the same session does not load a delegated one's.

Quotas, `allowedTools`, the wrapper for untrusted content and the
[customer-data guard](egress.md) are the agent's, as in any run.

## From a kon

```ts
handle: async ({ body }, { ctx }) => {
  const { agents } = ctx;
  if (!agents?.supports?.asRequester || !agents.requester) {
    // An older core ignores `asRequester` and would run as the agent.
    throw AppError.conflict("This Kitsuden cannot run agents on behalf of a person");
  }
  const asRequester = agents.requester(); // now, while the request is live

  const run = () =>
    agents.run({
      agentId: AGENT_ID,
      message: body.question,
      history: body.history,
      toolset: "kon:crm/assistant",
      asRequester,
    });
  // Out of the request's transaction: a model takes seconds.
  const result = await (ctx.db.background ? ctx.db.background(run) : run());
  return { answer: result.response };
},
```

- **Check `ctx.agents.supports?.asRequester` and refuse without it.** An older core does not
  know the field: it would run as the agent, with everything the agent sees.
- **Call `requester()` in the handler, before returning or opening a stream.** The request
  ends when the handler returns. After that it throws, and so it does in the body of an
  `async *handle`, a job, a cron, an event listener, a timer, a kon's startup and an
  operation an agent calls. It also throws when the request came with an agent's key, and inside
  `ctx.db.background`, even while the handler is still running: call it before, and use the handle inside.
- **Keep the handle and present it later.** It works outside the request, inside
  `ctx.db.background` or a stream, for 15 minutes, in the same process and only for the kon
  that asked for it. It holds no data: a copy, or one stored and read back, is refused.
- **`asRequester: undefined` throws.** A kon that lost the handle must not run as the agent
  without noticing. To run as the agent, leave the field out.
- **Put what the person may read in `context`, not in `message`.** The trace keeps `message`.
- `onEvent` and the result carry what the person may read. They are for that person only.

## Marking an operation `delegable`

`delegable: true` in `defineOperation` is the kon author's word that the operation is safe to
run as somebody else. The core checks its shape and refuses to define any other: a `GET`
with `permission` and without `permission.resourceScope`. It cannot check what the handler does.
Before marking one, read it, and everything it calls:

- **It returns no row it read with `ctx.db.asSystem()`.** That read skips the person's row
  security. The same goes for `ctx.db.background`, which reads as the system.
- **It dispatches no jobs.** A job keeps the person as its actor and not the agent, so it runs
  with all that person can do, without the agent's denials.
- **It writes nothing**: no counters, no "last read" marks. The agent has only been allowed to read.
- **It does not decide by looking for an agent.** `c.get("agent")` is empty and `user.role` is the
  person's, so a check such as "agents may not see amounts" does not fire. What tells it is
  `c.get("actingAgent")` (`{ agentId, agentName, scopes }`) and `user.actingAgent`
  (`{ id, scopes }`); in SQL, the settings `app.acting_agent_id` and `app.acting_agent_scopes`.
  `app.agent_scopes` is not set.
- **It logs no content.** The core keeps the content of a delegated run out of its own log. What
  the kon writes with `ctx.logger` or `console` is its own.

## What is kept of a run

Whoever administers the agents can read their traces, and may not be allowed to read what the
person read. So:

| Where                                  | Kept                                                                                                                                                                                                                                | Not kept                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The trace                              | The question (`message`), the session, the person's id (`metadata.onBehalfOf`), each tool's name, the names of the arguments it declares, whether it worked, how long each text was, which filters matched, tokens, model and times | The values of the arguments, the results, the answer (or its `data`), `history` and `context` |
| The agent's audit log                  | Each call, as the agent's, with the person's id (`details.onBehalfOf`), the argument names and, when it failed, why it was refused, the error's code or its length                                                                  | What the operation answered                                                                   |
| The server's log, when something fails | Which operation, the kind of error (its class, the SQLSTATE), the request id; of the model provider, the kind of error and its HTTP status                                                                                          | The message, the query, its parameters and the path                                           |

A tool the run was not offered appears as `[not an offered tool]`, and arguments the tool does
not declare are only counted: the model writes those names, and they can carry anything.

The conversation is the kon's to keep, under its own permissions.

## What it does not cover

- **A malicious kon.** A kon is code an administrator installed, and it runs inside the server.
  The handle protects from a kon's mistake, not from its intent.
- **A wrong `delegable`.** See above.
- **Jobs and schedules.** They have no live request, so there is nobody to act for.
- **Writing.** No operation other than a `GET` is ever delegated.
- **The model provider.** It gets the message, the context and what the tools returned, as in any
  run ([egress.md](egress.md)).

## Implementation

`apps/api/src/lib/requester.ts` (the handle), `services/agent-delegation.ts` (who may be acted
for, what a trace may keep), `lib/operations-mcp.ts` (the two passes), `services/agent-tools.ts`
(the check before each tool), `packages/engine/src/rls-request.ts` (the settings Postgres sees).
