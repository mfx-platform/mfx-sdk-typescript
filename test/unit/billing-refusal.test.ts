// A payment missing: the order refused with the platform's sentence, and the stopped account's 409.
//
// The platform refuses in two ways. In a cool-off (details.stage reminder) the account keeps its
// terminal and only the ways out are taken: a new order is 402 `billing_payment_required`, a close,
// a cancel and risk protection pass. After the stop a command is 409 `state_error` with
// `details.reason` `billing_suspended`, the close included, because the terminal is undeployed.
// Neither is retried by the SDK. An execution method returns the refusal as a result; any other
// call throws it.

import { describe, expect, it } from "vitest";

import { BillingPaymentRequiredError, MfxClient, StateError } from "../../src/index.js";
import { BASE, SEED, fake, json } from "./net.js";

const TERMINAL = "0191f0c2-aaaa-7bbb-8ccc-000000000001";
const COMMAND = "0191f0c2-bbbb-7ccc-8ddd-000000000001";
const WORDS =
  "A payment is missing on billing profile Default: top up to keep your accounts running.";
const STOPPED =
  "this account is stopped: its billing profile is suspended for non-payment; manage the position at your broker";

const client = (net: ReturnType<typeof fake>) =>
  new MfxClient(BASE, "mfxk_TEST", SEED, { fetch: net.fetch, sleep: () => Promise.resolve() });
const accepted = json(202, { command_id: COMMAND, state: "ACCEPTED", duplicate: false });
const reminder = json(402, {
  error: {
    code: "billing_payment_required",
    message: WORDS,
    details: { stage: "reminder", cause: "balance_used_up" },
  },
});
const stopped = json(409, {
  error: {
    code: "state_error",
    message: STOPPED,
    details: { terminal_id: TERMINAL, reason: "billing_suspended", state: "STOPPED" },
  },
});
const rules = {
  daily_loss: {
    limit: { pct: "5" },
    basis: "start_balance",
    warn_at: { pct: "4" },
    act_at: { pct: "5" },
    check_entries: true,
    actions: { kinds: ["notify", "block_entries"] },
  },
} as never;
const rejection = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => e,
  );

describe("in a cool-off a new order is refused with the sentence and the ways out pass", () => {
  it("refuses the order once and lets the ways out through", async () => {
    const net = fake(reminder, accepted, accepted, json(201, { id: "p-1" }));
    const c = client(net);
    const order = await c.execution.placeOrder(TERMINAL, {
      symbol: "EURUSD.sd",
      side: "buy",
      volume: "0.10",
      idempotencyKey: "open-1",
    });
    expect(order).toMatchObject({ ok: false, reason: "refused", retryable: false });
    expect(order.detail).toContain(WORDS);
    expect(net.calls).toHaveLength(1);

    const closed = await c.execution.closePosition(TERMINAL, 5001, { idempotencyKey: "close-1" });
    const cancelled = await c.execution.cancelOrder(TERMINAL, 5002, {
      idempotencyKey: "cancel-1",
    });
    expect(closed.reason).not.toBe("refused");
    expect(cancelled.reason).not.toBe("refused");
    await c.risk.createPolicy("Funded", rules, {
      reset: { zone: "broker" },
      idempotencyKey: "protect-1",
    });
    expect(net.calls.map((x) => x.init.method)).toEqual(["POST", "POST", "POST", "POST"]);
  });
});

describe("on a stopped account an open and a close are refused 409 and not retried", () => {
  it("returns each refusal and sends each once", async () => {
    const net = fake(stopped, stopped);
    const c = client(net);
    const opened = await c.execution.placeOrder(TERMINAL, {
      symbol: "EURUSD.sd",
      side: "buy",
      volume: "0.10",
      idempotencyKey: "open-2",
    });
    const closed = await c.execution.closePosition(TERMINAL, 5001, { idempotencyKey: "close-2" });
    for (const result of [opened, closed]) {
      expect(result).toMatchObject({ ok: false, reason: "refused", retryable: false });
      expect(result.detail).toContain(STOPPED);
    }
    expect(net.calls).toHaveLength(2);
  });
});

describe("a call that is not an order throws the 402 or the billing_suspended 409 once, and StateError reads reason and state", () => {
  it("throws each once and reads reason and state from details", async () => {
    const net = fake(reminder, stopped);
    const c = client(net);
    const refused = await rejection(
      c.risk.createPolicy("Funded", rules, {
        reset: { zone: "broker" },
        idempotencyKey: "protect-2",
      }),
    );
    expect(refused).toBeInstanceOf(BillingPaymentRequiredError);
    const error = await rejection(c.terminals.get(TERMINAL));
    expect(error).toBeInstanceOf(StateError);
    const state = error as StateError;
    expect(state.reason).toBe("billing_suspended");
    expect(state.state).toBe("STOPPED");
    expect(state.status).toBe(409);
    expect(net.calls).toHaveLength(2);

    const none = new StateError("m", 409, "state_error", {});
    expect(none.reason).toBeNull();
    expect(none.state).toBeNull();
    const odd = new StateError("m", 409, "state_error", { reason: "", state: { x: 1 } });
    expect(odd.reason).toBeNull();
    expect(odd.state).toBeNull();
  });
});

describe("a billing 402 names the write still allowed and whether a replay is unknown", () => {
  const refusal = (details: Record<string, unknown>) =>
    json(402, {
      error: { code: "billing_payment_required", message: WORDS, details },
    });
  const cases: ReadonlyArray<readonly [Record<string, unknown>, string | null, boolean]> = [
    [{ hint: "POSITION_CLOSE", replay_unknown: true }, "POSITION_CLOSE", true],
    [{ hint: "ORDER_CANCEL" }, "ORDER_CANCEL", false],
    [{ hint: "SOMETHING_NEW", replay_unknown: true }, "SOMETHING_NEW", true],
    [{ hint: null, replay_unknown: false }, null, false],
    [{ hint: 7, replay_unknown: "true" }, null, false],
    [{}, null, false],
  ];
  it("reads hint and replayUnknown from details, and neither when absent or the wrong type", async () => {
    const net = fake(...cases.map(([details]) => refusal(details)));
    const c = client(net);
    for (const [index, [, hint, replayUnknown]] of cases.entries()) {
      const error = await rejection(
        c.risk.createPolicy("Funded", rules, {
          reset: { zone: "broker" },
          idempotencyKey: `h-${index}`,
        }),
      );
      expect(error).toBeInstanceOf(BillingPaymentRequiredError);
      const billing = error as BillingPaymentRequiredError;
      expect([billing.hint, billing.replayUnknown]).toEqual([hint, replayUnknown]);
    }
    expect(net.calls).toHaveLength(cases.length);
  });
});
