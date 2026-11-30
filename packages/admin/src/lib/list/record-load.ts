/**
 * What a record page and the list's side panel share: the record's history (its change
 * log, snapshots and the approval proposals that touched it), which fields an edit sends,
 * and the API's field errors. The page and the panel only draw.
 */
import { getProposal, listProposals } from "$lib/services/approvals";

import {
  recordHistory,
  type ChangeLike,
  type HistoryEvent,
  type ProposalLike,
  type SnapshotLike,
} from "./history";
import type { RecordSource, Row } from "./source";

/** The approvals the history reads; injected, so the history can be tested without the API. */
export interface ProposalApi {
  list(): Promise<ProposalLike[]>;
  get(id: string): Promise<ProposalLike>;
}

/** The approvals API, for the team. */
export const teamProposals: ProposalApi = {
  list: () => listProposals({ limit: 200 }).then((r) => r.proposals as unknown as ProposalLike[]),
  get: (id) => getProposal(id) as unknown as Promise<ProposalLike>,
};

/** A proposal's path, as the record's API path: no query, no trailing slash, one spelling. */
const proposalPath = (path: string) =>
  path.split("?")[0]!.replace(/\/+$/, "").replace("/api/data-sets/", "/api/datasets/");

/**
 * The record's history, newest first. Proposals are the team's to see (`staff`): an agent
 * asked, a person decided. A part that fails leaves the rest.
 */
export async function loadRecordHistory(
  source: RecordSource,
  id: string,
  row: Row,
  { staff, proposals: api }: { staff: boolean; proposals?: ProposalApi }
): Promise<HistoryEvent[]> {
  const about = source.about(row);
  const apiPath = source.apiPath(id);
  let snapshots: SnapshotLike[] = [];
  let proposals: ProposalLike[] = [];
  let changes: ChangeLike[] = [];
  const team = staff && api ? api : null;
  await Promise.all([
    source
      .history?.(id)
      .then((list) => (changes = list))
      .catch(() => {}),
    source
      .snapshots?.(id)
      .then((list) => (snapshots = list))
      .catch(() => {}),
    team && apiPath
      ? team
          .list()
          .then(async (all) => {
            const mine = all.filter((p) => proposalPath(p.path) === apiPath);
            // The list has no diff: ask for the few that touch this record.
            proposals = await Promise.all(
              mine.slice(0, 20).map((p) => team.get(p.id).catch(() => p))
            );
          })
          .catch(() => {})
      : undefined,
  ]);
  // A recorded change that executed an approved proposal names its approver by user id:
  // the proposal has the name (the team's to read, like the rest of the approvals).
  const approvers: Record<string, string> = {};
  const listed = new Set(proposals.map((p) => p.id));
  const unnamed = [
    ...new Set(changes.map((c) => c.proposalId).filter((p): p is string => !!p)),
  ].filter((p) => !listed.has(p));
  if (team && unnamed.length > 0) {
    await Promise.all(
      unnamed.slice(0, 20).map((pid) =>
        team
          .get(pid)
          .then((p) => {
            if (p.decidedByName) approvers[pid] = p.decidedByName;
          })
          .catch(() => {})
      )
    );
  }
  const labels = Object.fromEntries(source.fields.map((f) => [f.key, f.label]));
  return recordHistory({ id, apiPath, about, snapshots, proposals, changes, labels, approvers });
}

/**
 * What an edit sends: the record whole when the source stores it whole (a dataset entry's
 * `data`), else only what changed. Whole means the form's fields over what the record already
 * had: the form does not carry every key (an entry's `ownerId`, which the owner rule of the
 * dataset reads), and sending only the form's fields erased them.
 */
export function changedValues(values: Row, initial: Row, whole = false): Row {
  if (whole) return { ...initial, ...values };
  return Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) => JSON.stringify(value ?? null) !== JSON.stringify(initial[key] ?? null)
    )
  );
}

/** The API's field errors (`errors: { field: message }` or a list of issues), by field. */
export function fieldErrorsOf(e: unknown): Record<string, string> {
  const body = (e as { body?: Record<string, unknown> })?.body;
  const out: Record<string, string> = {};
  const details = body?.details as { fields?: unknown } | undefined;
  const errors = body?.errors ?? body?.issues ?? body?.fields ?? details?.fields;
  if (Array.isArray(errors)) {
    for (const item of errors as Array<Record<string, unknown>>) {
      const path = Array.isArray(item.path) ? item.path.join(".") : (item.field ?? item.path);
      if (typeof path === "string" && path) out[path] = String(item.message ?? item.error ?? "");
    }
  } else if (errors && typeof errors === "object") {
    for (const [key, value] of Object.entries(errors as Record<string, unknown>)) {
      out[key] = Array.isArray(value) ? String(value[0]) : String(value);
    }
  }
  return out;
}
