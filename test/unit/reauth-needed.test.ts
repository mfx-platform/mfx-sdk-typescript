// An account whose access was withdrawn: the 409 `state_error` `reauth_needed`.
//
// A cTrader account whose access the trader withdrew, or that was revoked or expired, answers
// listTradingAccountSymbols, listTradingAccountDeals and getAccountCandles with 409 `state_error`
// whose `details.reason` is `reauth_needed` and `details.account_id` the account. The SDK already
// reads it as `StateError.reason`; nothing is retried.

import { describe, expect, it } from "vitest";

import { MfxClient, StateError } from "../../src/index.js";
import { BASE, SEED, fake, json } from "./net.js";

const ACCOUNT = "0191f0c2-aaaa-7bbb-8ccc-000000000001";
const from = new Date("2026-12-01T00:00:00Z");
const to = new Date("2026-12-02T00:00:00Z");
const reauth = json(409, {
  error: {
    code: "state_error",
    message: "this account's access was withdrawn; start a new grant for it",
    details: { account_id: ACCOUNT, reason: "reauth_needed" },
  },
});
const rejection = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => e,
  );

describe("symbols, deals and candles throw StateError reauth_needed once each", () => {
  it("reads the reason from details and does not retry", async () => {
    const net = fake(reauth, reauth, reauth);
    const c = new MfxClient(BASE, "mfxk_TEST", SEED, {
      fetch: net.fetch,
      sleep: () => Promise.resolve(),
    });
    const errors = [
      await rejection(c.tradingAccounts.symbols(ACCOUNT)),
      await rejection(c.tradingAccounts.dealsPage(ACCOUNT, { from, to })),
      await rejection(
        c.md.accountCandles(ACCOUNT, { symbol: "EURUSD", timeframe: "M1", from, to }),
      ),
    ];
    for (const error of errors) {
      expect(error).toBeInstanceOf(StateError);
      const state = error as StateError;
      expect(state.reason).toBe("reauth_needed");
      expect(state.status).toBe(409);
      expect(state.details["account_id"]).toBe(ACCOUNT);
    }
    expect(net.calls).toHaveLength(3);
  });
});
