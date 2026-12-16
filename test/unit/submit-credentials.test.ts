import { inspect } from "node:util";

import { describe, expect, it, vi } from "vitest";

import {
  MfxClient,
  MfxError,
  NotFoundError,
  Secret,
  UnsupportedBrokerError,
  ValidationError,
  type SubmitCredentials,
} from "../../src/index.js";
import { BASE, SEED, error, fake, json, type Handler } from "./net.js";

const ID = "0191F0C2-AAAA-7BBB-8CCC-000000000001";
const PASSWORD = "s3cret-Pepperstone!";
const ACCEPTED = {
  // Not a real reference: a fixture should not look like one.
  credential_ref_id: "00000000-0000-4000-8000-000000000001",
  terminal_id: ID.toLowerCase(),
  cred_type: "investor",
  execution_disabled: true,
  rotated: false,
  takes_effect: "first_login",
  operation_id: null,
};

const client = (net: { fetch: typeof fetch }) =>
  new MfxClient(BASE, "mfxk_TEST", SEED, { fetch: net.fetch, sleep: () => Promise.resolve() });
const ask = (over: Partial<Record<keyof SubmitCredentials, unknown>> = {}): SubmitCredentials =>
  ({
    login: 61587349,
    password: new Secret(PASSWORD),
    server: "EquitiSecurities-Demo",
    idempotencyKey: "cred-1",
    ...over,
  }) as SubmitCredentials;

/** Everything a thrown error shows: its message, its stack, and how it prints and serialises. */
const shown = (thrown: unknown): string =>
  [String(thrown), (thrown as Error).stack ?? "", inspect(thrown, { depth: 10 })].join("\n") +
  JSON.stringify(thrown);

async function thrownBy(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (caught) {
    return caught;
  }
  throw new Error("expected the call to throw");
}

describe("a broker login is put on a terminal once, and its password is never kept, logged or echoed", () => {
  it("sends the login once, in the body, with the key, and returns the reference", async () => {
    const net = fake(json(202, ACCEPTED));
    const logged: unknown[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(...args);
      }),
    );
    const timings: unknown[] = [];
    const mfx = new MfxClient(BASE, "mfxk_TEST", SEED, {
      fetch: net.fetch,
      onCall: (t) => timings.push(t),
    });
    let got;
    try {
      got = await mfx.terminals.submitCredentials(ID, ask({ credType: "investor" }));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]?.init.method).toBe("POST");
    expect(net.calls[0]?.url.pathname).toBe(`/v1/terminals/${ID.toLowerCase()}/credentials`);
    const headers = net.calls[0]?.init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("cred-1");
    expect(JSON.parse(new TextDecoder().decode(net.calls[0]?.init.body as Uint8Array))).toEqual({
      login: 61587349,
      password: PASSWORD,
      server: "EquitiSecurities-Demo",
      cred_type: "investor",
    });
    expect(got.execution_disabled).toBe(true);
    expect(got.credential_ref_id).toBe(ACCEPTED.credential_ref_id);
    expect(JSON.stringify(logged) + JSON.stringify(timings)).not.toContain(PASSWORD);
    expect(inspect(mfx, { depth: 10, showHidden: true })).not.toContain(PASSWORD);
    expect(JSON.stringify(mfx)).not.toContain(PASSWORD);
  });

  it("takes a plain string password and sends a master credential unless told", async () => {
    const net = fake(json(202, { ...ACCEPTED, cred_type: "master", execution_disabled: false }));
    await client(net).terminals.submitCredentials(ID, ask({ password: PASSWORD }));
    const body: unknown = JSON.parse(
      new TextDecoder().decode(net.calls[0]?.init.body as Uint8Array),
    );
    expect(body).toMatchObject({ password: PASSWORD, cred_type: "master" });
  });

  it("throws the platform's typed error, and none of them carries the password", async () => {
    const refusals: [Handler, new (...args: never[]) => MfxError][] = [
      [error(404, "not_found"), NotFoundError],
      [error(409, "broker_not_supported"), UnsupportedBrokerError],
      [error(400, "validation_error"), ValidationError],
    ];
    for (const [answer, type] of refusals) {
      const thrown = await thrownBy(client(fake(answer)).terminals.submitCredentials(ID, ask()));
      expect(thrown).toBeInstanceOf(type);
      expect(shown(thrown)).not.toContain(PASSWORD);
    }
  });

  it("does not retry a write whose network failed, and the failure does not carry the password", async () => {
    let sent = 0;
    const net = {
      fetch: (): Promise<Response> => {
        sent += 1;
        return Promise.reject(new TypeError("fetch failed"));
      },
    };
    const thrown = await thrownBy(client(net).terminals.submitCredentials(ID, ask()));
    expect(thrown).toBeInstanceOf(MfxError);
    expect(sent).toBe(1);
    expect(shown(thrown)).not.toContain(PASSWORD);
  });

  it("refuses a field the API would refuse before sending, naming the rule and never the password", async () => {
    const net = fake();
    const terminals = client(net).terminals;
    const bad: [Partial<Record<keyof SubmitCredentials, unknown>>, ErrorConstructor][] = [
      [{ idempotencyKey: undefined }, TypeError],
      [{ login: 0 }, RangeError],
      [{ login: 1.5 }, TypeError],
      [{ login: "61587349" }, TypeError],
      [{ server: "" }, RangeError],
      [{ server: "s".repeat(129) }, RangeError],
      [{ server: 7 }, TypeError],
      [{ credType: "admin" }, RangeError],
      [{ password: "" }, RangeError],
      [{ password: new Secret(PASSWORD.repeat(14)) }, RangeError],
      [{ password: 12345 }, TypeError],
    ];
    for (const [over, type] of bad) {
      const thrown = await thrownBy(terminals.submitCredentials(ID, ask(over)));
      expect(thrown).toBeInstanceOf(type);
      expect(shown(thrown)).not.toContain(PASSWORD);
    }
    await expect(terminals.submitCredentials("t-1", ask())).rejects.toBeInstanceOf(RangeError);
    expect(net.calls).toHaveLength(0);
  });
});

describe("a Secret prints as *** everywhere and gives its value only to reveal()", () => {
  it("shows *** in every printed and serialised form", () => {
    const secret = new Secret(PASSWORD);
    const forms = [
      String(secret),
      // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- the form tested
      `${secret}`,
      // eslint-disable-next-line @typescript-eslint/restrict-plus-operands -- the form tested
      "" + secret,
      inspect(secret),
      inspect({ secret }, { depth: 5, showHidden: true }),
      JSON.stringify({ secret }),
      Object.keys(secret).join(","),
    ];
    for (const form of forms) expect(form).not.toContain(PASSWORD);
    expect(String(secret)).toBe("Secret(***)");
    expect(inspect(secret)).toBe("Secret(***)");
    expect(JSON.stringify({ secret })).toBe('{"secret":"***"}');
  });

  it("gives the value to reveal() alone, and keeps it through a Secret of a Secret", () => {
    expect(new Secret(PASSWORD).reveal()).toBe(PASSWORD);
    expect(new Secret(new Secret(PASSWORD)).reveal()).toBe(PASSWORD);
  });

  it("refuses a value that is not a string, naming only its type", () => {
    const thrown = (() => {
      try {
        new Secret(12345 as unknown as string);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(thrown).toBeInstanceOf(TypeError);
    expect(String(thrown)).not.toContain("12345");
  });
});
