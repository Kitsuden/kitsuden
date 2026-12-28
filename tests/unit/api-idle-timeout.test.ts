/**
 * A slow answer is still an answer: Bun's idle limit in the API
 * ============================================================================
 *
 * `Bun.serve` closes a connection that sends no byte for 10 s, its default. A route
 * that needs longer to build its answer (a character builder that fills its slots from
 * datasets with thousands of rows, on a busy server) was cut with no status and no
 * line in the log, while the handler went on to finish with a 200 nobody received.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(join(__dirname, "../../apps/api/src/index.ts"), "utf8");

describe("the API's server", () => {
  it("declares how long a request may stay silent, above Bun's 10 s", () => {
    const server = SOURCE.slice(SOURCE.indexOf("export default {"));
    const seconds = Number(/^ {2}idleTimeout: (\d+),$/m.exec(server)?.[1]);
    expect(seconds).toBeGreaterThanOrEqual(30);
    // Bun refuses more than 255
    expect(seconds).toBeLessThanOrEqual(255);
  });
});
