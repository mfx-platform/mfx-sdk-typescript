import { describe, expect, it } from "vitest";

import { MfxClient, NotFoundError, ValidationError } from "../../src/index.js";
import type { CtraderReturnOrigins, MdServerSubscription } from "../../src/index.js";
import { BASE, SEED, error, fake, json } from "./net.js";

const SERVER = "0191F0C2-AAAA-7BBB-8CCC-000000000005";
const subscription = (intervalMs = 1000, state = "pending"): MdServerSubscription =>
  ({
    id: "0191f0c2-aaaa-7bbb-8ccc-0000000000a2",
    broker: { id: "0191f0c2-aaaa-7bbb-8ccc-000000000001", label: "Equiti" },
    server: { id: SERVER.toLowerCase(), label: "EquitiSecurities-Demo" },
    interval_ms: intervalMs,
    state,
    degraded_reason: null,
    degraded_since: null,
    degraded_cause: null,
    symbols: null,
    first_quote_at: null,
    created_at: "2026-12-14T08:00:00Z",
    updated_at: "2026-12-14T08:00:00Z",
  }) as MdServerSubscription;

const client = (net: ReturnType<typeof fake>) =>
  new MfxClient(BASE, "mfxk_TEST", SEED, { fetch: net.fetch, sleep: () => Promise.resolve() });
const sent = (init: RequestInit): unknown =>
  JSON.parse(new TextDecoder().decode(init.body as Uint8Array));

describe("a whole-server subscription is put, read and deleted on its own route", () => {
  it("puts, reads and deletes the subscription", async () => {
    const net = fake(
      json(200, subscription(500)),
      json(200, subscription()),
      json(200, subscription(500, "streaming")),
      () => new Response(null, { status: 204 }),
      error(404, "not_found"),
    );
    const md = client(net).md;

    const put = await md.putServerSubscription(SERVER, { idempotencyKey: "k1", intervalMs: 500 });
    expect(put.interval_ms).toBe(500);
    const first = net.calls[0];
    expect(first?.init.method).toBe("PUT");
    expect(first?.url.pathname).toBe(`/v1/md/servers/${SERVER.toLowerCase()}/subscription`);
    expect(sent(first?.init ?? {})).toEqual({ interval_ms: 500 });
    expect(new Headers(first?.init.headers).get("Idempotency-Key")).toBe("k1");

    await md.putServerSubscription(SERVER, { idempotencyKey: "k2" });
    expect(sent(net.calls[1]?.init ?? {})).toEqual({});

    const read = await md.serverSubscription(SERVER);
    expect(read.state).toBe("streaming");
    expect(net.calls[2]?.init.method).toBe("GET");
    expect(new Headers(net.calls[2]?.init.headers).get("Idempotency-Key")).toBeNull();

    await md.deleteServerSubscription(SERVER, { idempotencyKey: "k3" });
    expect(net.calls[3]?.init.method).toBe("DELETE");
    expect(new Headers(net.calls[3]?.init.headers).get("Idempotency-Key")).toBe("k3");

    await expect(md.serverSubscription(SERVER)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses an interval off the list and a bad id before sending", async () => {
    const net = fake();
    const md = client(net).md;
    await expect(
      md.putServerSubscription(SERVER, {
        idempotencyKey: "k",
        intervalMs: 300 as unknown as 200,
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(md.serverSubscription("nope")).rejects.toThrow();
    expect(net.calls).toHaveLength(0);
  });
});

const origins = (list: string[], enforced = true): CtraderReturnOrigins => ({
  origins: list,
  enforced,
});

describe("cTrader return origins are read and replaced as a whole list", () => {
  it("replaces, reads and clears the list", async () => {
    const net = fake(
      json(200, origins(["https://a.example.com", "https://b.example.com:8443"])),
      json(200, origins(["https://a.example.com"])),
      json(200, origins([], false)),
      error(422, "validation_error"),
    );
    const accounts = client(net).tradingAccounts;

    const stored = await accounts.setCtraderReturnOrigins(
      ["https://B.example.com:8443", "https://a.example.com"],
      { idempotencyKey: "k1" },
    );
    expect(stored.origins).toEqual(["https://a.example.com", "https://b.example.com:8443"]);
    const first = net.calls[0];
    expect(first?.init.method).toBe("PUT");
    expect(first?.url.pathname).toBe("/v1/accounts/ctrader/return-origins");
    expect(sent(first?.init ?? {})).toEqual({
      origins: ["https://B.example.com:8443", "https://a.example.com"],
    });
    expect(new Headers(first?.init.headers).get("Idempotency-Key")).toBe("k1");

    const read = await accounts.ctraderReturnOrigins();
    expect(read.origins).toEqual(["https://a.example.com"]);
    expect(net.calls[1]?.init.method).toBe("GET");

    const cleared = await accounts.setCtraderReturnOrigins([], { idempotencyKey: "k2" });
    expect(sent(net.calls[2]?.init ?? {})).toEqual({ origins: [] });
    expect(cleared.enforced).toBe(false);

    await expect(
      accounts.setCtraderReturnOrigins(["http://nope"], { idempotencyKey: "k3" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses more than 20 origins before sending", async () => {
    const net = fake();
    const many = Array.from({ length: 21 }, (_, i) => `https://h${String(i)}.example.com`);
    await expect(
      client(net).tradingAccounts.setCtraderReturnOrigins(many, { idempotencyKey: "k" }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      client(net).tradingAccounts.setCtraderReturnOrigins("https://a.example.com" as never, {
        idempotencyKey: "k",
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(net.calls).toHaveLength(0);
  });
});
