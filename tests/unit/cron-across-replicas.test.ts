/**
 * Cron actions on several replicas (lib/cron-scheduler.ts): each replica reconciles its jobs with
 * the actions table, so an expression edited through another replica, a new action or a deleted
 * one is caught up here too.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  getCronJobStatus,
  reconcileCronJobs,
  stopAllCronJobs,
} from "../../apps/api/src/lib/cron-scheduler";

afterEach(() => stopAllCronJobs());

const action = (id: string, cronExpression: string | null, status = "active") =>
  ({
    id,
    name: id,
    slug: id,
    trigger: "cron",
    status,
    triggerConfig: cronExpression ? { cronExpression } : {},
  }) as never;

describe("reconcileCronJobs", () => {
  it("schedules what the table has, and only what changed", () => {
    expect(reconcileCronJobs([action("a", "0 * * * *"), action("b", "*/5 * * * *")])).toEqual({
      scheduled: 2,
      removed: 0,
    });
    // The same table a minute later: nothing to do.
    expect(reconcileCronJobs([action("a", "0 * * * *"), action("b", "*/5 * * * *")])).toEqual({
      scheduled: 0,
      removed: 0,
    });
    expect(
      getCronJobStatus()
        .map((j) => j.actionId)
        .sort()
    ).toEqual(["a", "b"]);
  });

  it("reschedules an edited expression and drops a paused or deleted action", () => {
    reconcileCronJobs([action("a", "0 * * * *"), action("b", "*/5 * * * *")]);
    expect(
      reconcileCronJobs([action("a", "30 * * * *"), action("b", "*/5 * * * *", "paused")])
    ).toEqual({
      scheduled: 1,
      removed: 1,
    });
    expect(getCronJobStatus().map((j) => j.actionId)).toEqual(["a"]);
    expect(reconcileCronJobs([])).toEqual({ scheduled: 0, removed: 1 });
    expect(getCronJobStatus()).toEqual([]);
  });

  it("does not retry a broken expression every minute", () => {
    const errors = console.error;
    console.error = () => {};
    try {
      expect(reconcileCronJobs([action("x", "not a cron")]).scheduled).toBe(1);
      expect(reconcileCronJobs([action("x", "not a cron")]).scheduled).toBe(0);
    } finally {
      console.error = errors;
    }
  });
});
