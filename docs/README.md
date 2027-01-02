# Kitsuden documentation

One path, in order. Everything a new user needs is on it; anything not linked
from here is reference.

## 1. Start

- **What Kitsuden is**: the action runtime for AI agents, a backend on Postgres
  with row-level security and human approval ([README](../README.md),
  [threat model](threat-model.md)).
- **Install for real**: [docs/install](install/README.md).

## 2. Models

- [The first five minutes](first-five-minutes.md): a project from npm, lite mode,
  `createadmin`, a kon with `kitsuden install`
- [Your first model in five minutes](first-model.md)
- [Models: `defineModel`](agents/models.md), including day-2 changes on tables
  with rows
- [Writing a kon](kons/README.md): operations, the request transaction,
  streaming operations (`output.flow`)
- What a kon can build on: [events](kons/events.md) between kons,
  [links](kons/links.md) and their relation names, [entities](kons/entities.md)
  (records with fields and no migration), [sealed secrets](kons/secrets.md) and
  [periodic tasks](kons/schedules.md) that run once across replicas,
  [workers](kons/workers.md) (long-running processes, one instance across
  replicas), [queues](kons/queues.md) scoped to each kon, and
  [knowledge](kons/knowledge.md): one search by meaning and words over a kon's own texts
- [Evals for a kon](kons/evals.md): can an agent do its job with the kon's tools?
- [Automation rules](automation.md): when an event meets conditions, run steps;
  dry run and run history
- [Reports](reports.md): aggregate queries, saved reports and dashboards

## 3. Permissions

- [Agent permissions, keys and quotas](agents/permissions.md)
- [What runs cost](agents/spend.md): a step per model call (tokens, latency, cost), your price
  table, and caps on tokens and US dollars per agent
- [Errors and safe retries](install/errors-and-retries.md)

## 4. Agents and approvals

- [Agents acting for the person who asks](agents/on-behalf.md): that person's rows, within
  the agent's own scopes
- [Human approval](agents/approvals.md), and being told when a proposal is
  resolved (SSE or signed webhook)
- [Typed clients](agents/clients.md) (TypeScript, Python, MCP)
- [Record history](record-history.md): who changed a record, an agent or a person, and
  which fields; and the explorer's search and filters
- [Local AI](agents/local-ai.md): embeddings, semantic search, a second opinion
  on proposals
- [Limit on what leaves](agents/egress.md): customer data marks and where the
  values an execution read may go
- [External MCP servers](agents/external-mcp.md): tool fingerprints and their
  human review

## 5. Deployment

- [Server install](install/server.md) and [variables](install/variables.md)
- [Background jobs: the Postgres queue](install/queue.md)
- [PgBouncer](install/pgbouncer.md) · [Runtimes: Bun, Node, why not edge](install/runtimes.md)
- [Upgrades and backups](install/upgrade-and-backups.md)
- [Operations: migrations, RLS and backups](operations.md)
- [Security scanning](security-scanning.md): what CI scans, what blocks a release
