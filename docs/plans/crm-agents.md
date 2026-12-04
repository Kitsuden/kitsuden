# Plan: CRM agents with a job

Status: built 2026-12-04, uncommitted (core in ../kitsuden-search, kon-crm 1.1.0 in ../kitsuden-kons-search).
A1–A4 in kon-crm (`crm.jobs.ts`, `crm.moves.ts`, `agents/*.json`); B1 resume, B2 processors and B3
deterministic scores in the core (migration 0100, `services/agent-resume.ts`, `agent-processors.ts`,
`agent-scores.ts`); B4 in kon-assistant. Defaults taken while the owner's answers are open: meeting text comes
from the caller (any source), scores are deterministic only (no judge model).

Sources read: Mastra (Apache-2.0; its `ee/` folders are under
an enterprise licence, ideas only), Pipedrive's Nova, Creatio's AI Studio, trycompai/crm (MIT, built on
Vercel's eve, not on Mastra).

## What already exists (checked in the code, do not rebuild)

- Agent identities, fine-grained scopes, quotas and budgets, MCP, tool groups (`kon:crm/assistant`,
  `kon:crm/sales`…), `AGENT_GUIDE.md` served by `get-agent-guide`.
- Human approval with proposals, the ledger (evidence, per-field diff, a person decides field by field),
  unattended runs (`hold` or `deny` with an alternative), SSE when a proposal is decided.
- kon-crm: `record-observation` with priced evidence kinds, suggestions only a person accepts, a
  deterministic contact score, duplicate detection, stage actions, emails as activities, events that wake
  an agent (`crm:deal:created`, `crm:email:received`…).
- Provenance on untrusted content, egress control, the brain (notes, claims with evidence).

So Kitsuden already has what Creatio advertises as governance and what trycompai calls "record a fact".
What is missing is agents with a named job, and three engine pieces Mastra has.

## A. Jobs in kon-crm

| #   | Job                                 | Like            | What is new                                                                                                                                                                                                                                                                                                                                                        |
| --- | ----------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | Brief before a meeting              | Pipedrive Nova  | `get-deal-brief`: one read-only operation that assembles the deal, its stage requirements, its people, the last activities and emails, open tasks and pending suggestions (and koe conversations when kon-koe is installed). Deterministic; a model only writes the prose on top. Tool group `kon:crm/brief`. Can run from the agenda (N minutes before an event). |
| A2  | Updates after a meeting or an email | Pipedrive Nova  | `propose-deal-update`: the agent sends one bundle (note, next task, stage move, observations) from notes or a transcript; it is ONE proposal a person approves in a click or field by field, through the core ledger. Recording and transcribing calls is out of scope: the text comes from koe, an email or a paste.                                              |
| A3  | Steward in the background           | trycompai/crm   | `list-stale-deals` (deterministic: no activity for N days, N per stage) and `schedule-recheck` (the agent queues its own revisit of a record, with a `dedupeKey`). Enrichment keeps using `record-observation`. Tool group `kon:crm/steward`; runs unattended with `deny`.                                                                                         |
| A4  | Ready-made agents                   | Creatio's twins | Agent presets shipped by the kon: prompt, tool group, scopes, trigger and unattended mode, installed from the panel like `presets/law-firm.json`. Three to start: brief, after-meeting, steward.                                                                                                                                                                   |

## B. Engine pieces in the core (ideas from Mastra)

| #   | Piece                                 | Mastra's name                                    | Why                                                                                                                                                                                                                                       |
| --- | ------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Resumable agent runs                  | workflow `suspend()` / `resume()`                | Today a run that gets a `202` ends there. Store the run (messages and the held tool call) and continue it when the proposal is decided; the decision event already exists. Table `agent_runs`. This is what makes A2 feel like one click. |
| B2  | Processors before and after the model | `inputProcessors` / `outputProcessors`, tripwire | Hooks in `agent-engine.ts`: redact personal data for public audiences, stop on cost, flag injected instructions using the provenance marks that already exist. `block`, `redact` or `warn`.                                               |
| B3  | Scores on real runs                   | scorers with sampling                            | Score a sample of runs and keep the result: deterministic checks first (did it name a record id, did it record a source, did it retry a 403), a judge model as an option. Table `agent_run_scores`, a panel view per agent.               |
| B4  | Summaries of long conversations       | observational memory                             | For koe threads: a background job turns old messages into observations. Belongs to kon-chat; last.                                                                                                                                        |

## Not copied

- Mastra's working memory: for a CRM the record and its evidence ARE the memory (trycompai's point).
- Mastra's agents, tools, MCP, model router, RAG: the core has its own; RAG is `knowledge-in-core.md`.
- Anything under Mastra's `ee/` (its agent builder): enterprise licence.
- A score or a win probability produced by a model: the CRM's rule is that numbers come from rules.

## Order

1. A1 and A3: kon-crm only, no core change.
2. B1, then A2 on top of it.
3. A4 once the three jobs exist.
4. B3, then B2. B4 after `knowledge-in-core.md`.

## Open questions for the owner

- Where meeting text comes from first: koe conversations, emails, or a paste box.
- Whether B3 may use a judge model (cost) or deterministic checks only.
