import { describe, expect, test } from "bun:test";
import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import {
  claimSecrets,
  SCRUBBED,
  SecretScrubber,
  scrubbingGateway,
  scrubbingLogger,
} from "./secret-scrubber.ts";

describe("claimSecrets", () => {
  test("holds the remote MCP route's token beside the others", () => {
    const claim = {
      session_credential: "wsc_1",
      runtime_config: {
        provider: { auth: { token: "wep_1" } },
        mcp_servers: [{ name: "fake", access: { token: "wem_1" } }],
      },
      workspace: { repository: {} },
      object_store: { access: { token: "weo_1" } },
      packages: { access: { token: "packages-token" } },
    } as unknown as BootstrapClaimResponse;
    expect(claimSecrets(claim, "nonce")).toContain("wem_1");
  });

  test("holds the egress trace ID the proxy variables carry", () => {
    const claim = {
      session_credential: "wsc_1",
      runtime_config: { provider: { auth: { token: "wep_1" } } },
      workspace: { repository: null },
      object_store: { access: { token: "weo_1" } },
      packages: { access: { token: "wek_1" } },
      egress_report: { kind: "egress_token", token: "wed_1" },
    } as unknown as BootstrapClaimResponse;
    expect(claimSecrets(claim, "nonce")).toContain("wed_1");
  });

  test("holds an attached repository's token when the session has no repository", () => {
    const claim = {
      session_credential: "wes_1",
      runtime_config: { provider: { auth: { token: "wep_1" } } },
      workspace: {
        repository: null,
        additional_repositories: [
          { id: "docs", access: { kind: "egress_token", token: "wer_1" } },
        ],
      },
      object_store: { access: { token: "weo_1" } },
      packages: { access: { token: "packages-token" } },
    } as unknown as BootstrapClaimResponse;
    expect(claimSecrets(claim, "nonce")).toContain("wer_1");
  });
});

describe("SecretScrubber", () => {
  test("replaces each known value wherever it sits, keys included", () => {
    const scrubber = new SecretScrubber([
      "token-abcdefgh",
      "token-abcdefgh-longer",
      null,
      undefined,
    ]);
    expect(
      scrubber.scrub<Record<string, unknown>>({
        text: "a token-abcdefgh-longer and token-abcdefgh",
        list: ["x token-abcdefgh y", 3, null, true],
        "token-abcdefgh": { nested: "token-abcdefgh" },
      }),
    ).toEqual({
      text: `a ${SCRUBBED} and ${SCRUBBED}`,
      list: [`x ${SCRUBBED} y`, 3, null, true],
      [SCRUBBED]: { nested: SCRUBBED },
    });
  });

  test("a short value goes wherever it stands alone, as in an environment dump", () => {
    // The local stack's keys are `test`: dropped for being short, such a
    // value would reach the event stream through /proc/1/environ.
    const scrubber = new SecretScrubber(["test", "a.b"]);
    expect(
      scrubber.scrub([
        "AWS_SECRET_ACCESS_KEY=test\0HOME=/home/worker",
        "key: test",
        "testing the tests, a.b and axb",
      ]),
    ).toEqual([
      `AWS_SECRET_ACCESS_KEY=${SCRUBBED}\0HOME=/home/worker`,
      `key: ${SCRUBBED}`,
      `testing the tests, ${SCRUBBED} and axb`,
    ]);
  });

  test("with nothing to hide it changes nothing", () => {
    const value = { a: ["b", { c: "d" }] };
    expect(new SecretScrubber([]).scrub(value)).toEqual(value);
  });
});

describe("a text too long to be checked", () => {
  const unchecked = "a ".repeat(17 * 1024 * 1024);
  const scrubber = new SecretScrubber([crypto.randomUUID()]);

  function rig() {
    const events: unknown[] = [];
    const asked: unknown[] = [];
    const gateway = scrubbingGateway(
      {
        appendEvents: async (request) => {
          events.push(request);
          return {} as never;
        },
        pendingControl: async () => ({}) as never,
        registerPending: async (request) => {
          asked.push(request);
          return {} as never;
        },
      },
      scrubber,
    );
    return { gateway, events, asked };
  }

  test("is left out of an event, and the event goes on with the rest", async () => {
    const { gateway, events } = rig();
    await gateway.appendEvents({
      events: [{ text: unchecked, turn: "7" }],
    } as never);
    expect(events).toHaveLength(1);
    const [sent] = events as [{ events: [{ text: string; turn: string }] }];
    expect(sent.events[0].turn).toBe("7");
    expect(sent.events[0].text.length).toBeLessThan(500);
    expect(sent.events[0].text).not.toBe("");
    expect(sent.events[0].text).not.toContain("a a");
  });

  test("keeps a request from being asked at all", async () => {
    const { gateway, asked } = rig();
    await expect(
      gateway.registerPending({ input: { command: unchecked } } as never),
    ).rejects.toMatchObject({ code: "INPUT_TOO_LARGE" });
    expect(asked).toEqual([]);
  });

  test("is left out of a log line, and the line is written", () => {
    const lines: unknown[] = [];
    const write = (event: string, fields?: Record<string, unknown>) => {
      lines.push([event, fields]);
    };
    scrubbingLogger(
      { info: write, warn: write, error: write },
      () => scrubber,
    ).info("turn_failed", { message: unchecked, turn: 7 });
    expect(lines).toEqual([
      ["turn_failed", { message: expect.not.stringContaining("a a"), turn: 7 }],
    ]);
  });
});
