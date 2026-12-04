# What Kitsuden is, and where it stops

Kitsuden is an open-source backend for apps that AI agents use. You declare a model once and get the
REST API, the MCP tools and the admin panel. Agents get their own keys with narrow scopes, every write is
audited, and anything risky waits for a person to approve it.

**Status: beta (`0.9.0-beta`).** It runs real sites every day, but the public repository is new. Expect
rough edges, and read [docs/install/](docs/install/README.md) before deploying.

## Who it is for

- **It fits** a developer, or someone working with a coding agent, who can run Docker and follow an
  install guide.
- **It fits** a team that wants agents to touch real data without handing them the database password.
- **It is not** a no-code app builder. Nobody writes your frontend for you: `kitsuden new` gives you a
  starter site to build on.
- **It is not** a hosted service. You run it on your own machine or server, and you look after it there.

## What it does

| Part       | What you get                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------- |
| Models     | One declaration becomes a table, a migration, REST routes, MCP tools and a panel screen         |
| Agent keys | Scopes per kon, operation and dataset, explicit denials, quotas and expiry                      |
| Approvals  | Sensitive operations (every `DELETE` by default) become proposals that a person approves        |
| Audit      | Every write, error and blocked write, per actor                                                 |
| Queue      | Durable jobs written in the same transaction as the request, with retries and schedules         |
| Kons       | Optional modules (blog, store, CRM, wiki…) installed with `kitsuden kon add`                    |
| Grimoires  | Ready-made sets of kons for one use (a store, a game site, tournaments) switched on in one step |

## What it does not do

- **It does not stop a malicious administrator.** An admin can widen scopes and approve anything.
  Kitsuden records it; it does not prevent it.
- **It does not judge what a model says.** It limits what an agent can _do_. It does not detect prompt
  injection; human approval is the line that matters.
- **It does not look after your server.** Backups, disk encryption, network isolation and OS updates are
  yours ([server](docs/install/server.md)).
- **It does not publish or deploy for you.** Nothing leaves your machine unless you deploy it.
- **It does not run on edge or serverless platforms.** It assumes one long-running API next to its
  Postgres.

## Limits you should know

- **The code sandbox is a brake, not a wall.** Code actions are off by default in production. When on,
  they run in QuickJS inside a separate process with an empty environment, but the sandbox has had no
  external review: do not run untrusted code in it.
- **Row security only holds with the right database role.** The API must connect as a role without
  `BYPASSRLS`. It checks this at startup; do not work around the check.
- **The customer-data limit catches copies, not disguises.** Values an agent read are blocked from
  leaving as they were read. Encoded, split or reworded copies get through.
- **External MCP tools are reviewed by what they announce.** A tool can still do something its
  description does not say.
- **Kons from other authors are not reviewed by this project.** Install them as you would any
  dependency.

The full list, with the mechanism behind each line: [threat model](docs/threat-model.md). How to report a
problem: [SECURITY.md](SECURITY.md).
