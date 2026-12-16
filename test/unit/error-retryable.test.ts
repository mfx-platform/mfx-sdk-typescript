// An error says whether sending the same request again can work, and the catalogue decides.
//
// The contract's `x-error-catalogue` holds `retryable` once per code. `state_error` is false, but
// its reason `target_not_read` (a billing hold, the position or pending order not read yet) must be
// sent again after Retry-After. The contract now puts that in the catalogue as `retryable_reasons`
// on the row, so an SDK reads it instead of the prose. This file holds the SDK's table to the
// vendored contract.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { errorFor } from "../../src/errors.js";

interface Entry {
  code: string;
  kind: string;
  retryable: boolean;
  reasons: string[];
}

/** The http entries of x-error-catalogue, read line by line: no YAML library is a dependency. */
function httpEntries(): Entry[] {
  const lines = readFileSync(new URL("../../spec/openapi.yaml", import.meta.url), "utf8").split(
    /\r?\n/,
  );
  const out: Entry[] = [];
  let cur: Entry | undefined;
  let inReasons = false;
  for (const line of lines.slice(lines.indexOf("x-error-catalogue:") + 1)) {
    if (/^\S/.test(line)) break;
    const code = line.match(/^ {2}- code: (\S+)$/)?.[1];
    if (code !== undefined) {
      cur = { code, kind: "", retryable: false, reasons: [] };
      out.push(cur);
      inReasons = false;
      continue;
    }
    const kind = line.match(/^ {4}kind: (\S+)$/)?.[1];
    const flag = line.match(/^ {4}retryable: (true|false)$/)?.[1];
    const reason = line.match(/^ {4}- (\S+)$/)?.[1];
    if (cur === undefined) continue;
    if (kind !== undefined) cur.kind = kind;
    else if (flag !== undefined) cur.retryable = flag === "true";
    else if (/^ {4}retryable_reasons:$/.test(line)) inReasons = true;
    else if (inReasons && reason !== undefined) cur.reasons.push(reason);
    else inReasons = false;
  }
  return out.filter((e) => e.kind === "http");
}

describe("state_error is retryable for target_not_read and for no other reason", () => {
  it("reads the reason of the code, and only of that code", () => {
    const held = errorFor("state_error", "not read yet", 409, { reason: "target_not_read" }, 5);
    expect(held.retryable).toBe(true);
    expect(held.retryAfterS).toBe(5);
    expect(errorFor("state_error", "no", 409, { reason: "terminal_not_active" }).retryable).toBe(
      false,
    );
    expect(errorFor("state_error", "no", 409).retryable).toBe(false);
    expect(errorFor("conflict", "no", 409, { reason: "target_not_read" }).retryable).toBe(false);
  });
});

describe("the SDK reads the vendored catalogue's retryable and retryable_reasons for every http code", () => {
  it("matches the spec", () => {
    const entries = httpEntries();
    expect(entries.length).toBeGreaterThan(50);
    for (const e of entries) {
      // The code alone, and the code with a reason no entry lists: the entry's own flag holds.
      expect(errorFor(e.code, "x", 409).retryable, e.code).toBe(e.retryable);
      expect(errorFor(e.code, "x", 409, { reason: "no_such_reason" }).retryable, e.code).toBe(
        e.retryable,
      );
      // Each listed reason is retryable under its code; no code but the listed ones lists any.
      for (const reason of e.reasons) {
        expect(errorFor(e.code, "x", 409, { reason }).retryable, `${e.code}/${reason}`).toBe(true);
      }
    }
    expect(entries.filter((e) => e.reasons.length).map((e) => e.code)).toEqual(["state_error"]);
    expect(errorFor("a_code_from_next_year", "?", 418).retryable).toBe(false);
  });
});
