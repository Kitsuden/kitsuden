/**
 * `ctx.site.social()`: the site's social links, as the panel stores them
 *
 * The core gives the links no meaning and asks no network anything about them. A kon that knows
 * a network (kon-streamers and Twitch, for one) reads its key.
 */
import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";

let rows: unknown[] | Error = [];
let reads = 0;

mock.module("../db", () => ({
  mergedSchema: {},
  db: {
    select: () => ({
      from: () => ({
        limit: async () => {
          reads++;
          if (rows instanceof Error) throw rows;
          return rows;
        },
      }),
    }),
  },
}));

import { forgetSiteSettings, siteSocial } from "../lib/site-settings";

afterAll(() => {
  mock.restore();
});

describe("siteSocial", () => {
  beforeEach(() => {
    forgetSiteSettings();
    reads = 0;
  });

  it("returns the links exactly as stored", async () => {
    rows = [{ social: { twitch: "mychannel", discord: "https://discord.gg/x" } }];
    expect(await siteSocial()).toEqual({ twitch: "mychannel", discord: "https://discord.gg/x" });
  });

  it("is empty when nothing is saved", async () => {
    rows = [];
    expect(await siteSocial()).toEqual({});
    forgetSiteSettings();
    rows = [{ social: null }];
    expect(await siteSocial()).toEqual({});
  });

  it("is empty, not an error, when the settings cannot be read", async () => {
    rows = new Error("no database");
    expect(await siteSocial()).toEqual({});
  });

  it("reads once and serves from memory until the settings are saved", async () => {
    rows = [{ social: { twitch: "one" } }];
    await siteSocial();
    rows = [{ social: { twitch: "two" } }];
    expect(await siteSocial()).toEqual({ twitch: "one" });
    expect(reads).toBe(1);

    forgetSiteSettings();
    expect(await siteSocial()).toEqual({ twitch: "two" });
  });

  it("hands out a copy: a kon cannot change what the next kon reads", async () => {
    rows = [{ social: { twitch: "mychannel" } }];
    const first = await siteSocial();
    first.twitch = "changed";
    expect(await siteSocial()).toEqual({ twitch: "mychannel" });
  });
});
