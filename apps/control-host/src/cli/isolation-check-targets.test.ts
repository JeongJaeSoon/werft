import { describe, expect, test } from "bun:test";
import {
  handoffData,
  isolationCheckTargetsMain,
  type KubeRequest,
} from "./isolation-check-targets.ts";

const ARGS = [
  "--namespace",
  "werft-workers",
  "--config-map",
  "ap-werft-isolation-handoff",
];
const PROXY = "10.96.0.28:3128";
const CLOSED =
  "api=10.96.0.30:3000 authorizer=10.96.0.31:3100 internal=10.96.0.32:3200";

/** The variables the hook's Pod is given for the two values. */
const given = (proxy?: string, closed?: string) => ({
  WERFT_HANDOFF_PROXY: proxy,
  WERFT_HANDOFF_CLOSED: closed,
});

type Sent = Parameters<KubeRequest>[0];

/** The command, with the API server answering `status` (or failing) to each request. */
async function run(
  env: Record<string, string | undefined>,
  answer: number | Error = 200,
  argv = ARGS,
) {
  const sent: Sent[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const exit = await isolationCheckTargetsMain(argv, {
    env,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    async openDatabase() {
      throw new Error("the hook opens no database");
    },
    async kubeRequest(request) {
      sent.push(request);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return { exit, sent, out, err };
}

describe("the isolation-check-targets command", () => {
  test("C1: patches the two values into the named ConfigMap and prints them", async () => {
    const ran = await run(given(PROXY, CLOSED));
    expect(ran.exit).toBe(0);
    expect(ran.sent).toEqual([
      {
        method: "PATCH",
        path: "/api/v1/namespaces/werft-workers/configmaps/ap-werft-isolation-handoff",
        contentType: "application/merge-patch+json",
        body: `{"data":{"PROXY":"10.96.0.28:3128","CLOSED":"api=10.96.0.30:3000 authorizer=10.96.0.31:3100 internal=10.96.0.32:3200"}}`,
      },
    ]);
    expect(ran.out).toEqual([
      `{"handed_over":{"PROXY":"10.96.0.28:3128","CLOSED":"api=10.96.0.30:3000 authorizer=10.96.0.31:3100 internal=10.96.0.32:3200"}}`,
    ]);
    expect(ran.err).toEqual([]);
  });

  test("C2: an IPv6 address is handed over as it is", async () => {
    const ran = await run(
      given("fd00:10:96::28:3128", "api=fd00:10:96::30:3000"),
    );
    expect(ran.exit).toBe(0);
    expect(JSON.parse(ran.sent[0]?.body ?? "{}")).toEqual({
      data: { PROXY: "fd00:10:96::28:3128", CLOSED: "api=fd00:10:96::30:3000" },
    });
  });

  test("C3: a variable the kubelet left unfilled is handed over as written", async () => {
    const ran = await run(
      given(PROXY, "api=$(AP_WERFT_API_SERVICE_HOST):3000"),
    );
    expect(ran.exit).toBe(0);
    expect(JSON.parse(ran.sent[0]?.body ?? "{}").data.CLOSED).toBe(
      "api=$(AP_WERFT_API_SERVICE_HOST):3000",
    );
  });

  test("C3b: the names the check reads (PROXY, CLOSED) are not the ones the hook is given", async () => {
    const ran = await run({ PROXY, CLOSED });
    expect(ran.exit).toBe(0);
    expect(ran.sent).toEqual([]);
    expect(ran.err).toEqual([
      "isolation-check-targets: refused PROXY: it is not set",
    ]);
  });

  test.each([
    [
      "a shell metacharacter in the proxy host",
      given("10.96.0.28;id:3128", CLOSED),
    ],
    ["a name in place of an address", given("evil.example:3128", CLOSED)],
    ["a port above 65535", given(PROXY, "api=10.96.0.30:70000")],
    ["a port of 0", given(PROXY, "api=10.96.0.30:0")],
    ["an upper-case target name", given(PROXY, "API=10.96.0.30:3000")],
    ["a target without a name", given(PROXY, "10.96.0.30:3000")],
    ["a glob in a target", given(PROXY, "api=*:3000")],
    ["an empty CLOSED", given(PROXY, "  ")],
    ["a variable with a lower-case name", given("$(ap_werft):3128", CLOSED)],
    ["a zone ID in the proxy host", given("::1%lo:8080", CLOSED)],
    ["an unknown zone ID in the proxy host", given("::1%bogus:8080", CLOSED)],
    ["a zone ID in a target host", given(PROXY, "api=::1%lo:8080")],
    ["an unknown zone ID in a target host", given(PROXY, "api=::1%bogus:8080")],
  ])("C4: %s is refused, nothing is sent, exit 0", async (_name, env) => {
    const ran = await run(env);
    expect(ran.exit).toBe(0);
    expect(ran.sent).toEqual([]);
    expect(ran.out).toEqual([]);
    expect(ran.err).toHaveLength(1);
    expect(ran.err[0]).toStartWith("isolation-check-targets: refused ");
  });

  test("C4b: a zone ID in a target host is refused for the zone ID, not for another reason", async () => {
    const ran = await run(given(PROXY, "api=::1%lo:8080"));
    expect(ran.err).toEqual([
      "isolation-check-targets: refused CLOSED: its host carries a zone ID",
    ]);
  });

  test("C5: an API server that answers 403 is a line with the code, no body, no credential, exit 0", async () => {
    const ran = await run(given(PROXY, CLOSED), 403);
    expect(ran.exit).toBe(0);
    expect(ran.out).toEqual([]);
    expect(ran.err).toEqual([
      "isolation-check-targets: the API server answered 403, so no address was handed over",
    ]);
    expect(ran.err.join("\n").toLowerCase()).not.toContain("token");
    expect(ran.err.join("\n").toLowerCase()).not.toContain("bearer");
  });

  test("C5: a request that fails is named by its class alone, exit 0", async () => {
    const ran = await run(
      given(PROXY, CLOSED),
      new Error("connect 10.96.0.1:443 with Bearer abc"),
    );
    expect(ran.exit).toBe(0);
    expect(ran.err).toEqual([
      "isolation-check-targets: the API server was not reached (Error), so no address was handed over",
    ]);
  });

  test("C6: no proxy address sends nothing and exits 0", async () => {
    const ran = await run(given(undefined, CLOSED));
    expect(ran.exit).toBe(0);
    expect(ran.sent).toEqual([]);
    expect(ran.err).toEqual([
      "isolation-check-targets: refused PROXY: it is not set",
    ]);
  });

  test.each([
    [
      "a namespace that is not a name",
      ["--namespace", "Not_A_Name", "--config-map", "x"],
    ],
    [
      "a ConfigMap name with a path in it",
      ["--namespace", "werft-workers", "--config-map", "a/b"],
    ],
    ["an unknown option", [...ARGS, "--force"]],
    ["no option", []],
  ])("%s is a line on stderr, nothing sent, exit 0", async (_name, argv) => {
    const ran = await run(given(PROXY, CLOSED), 200, argv);
    expect(ran.exit).toBe(0);
    expect(ran.sent).toEqual([]);
    expect(ran.err).toHaveLength(1);
    expect(ran.err[0]).toStartWith("isolation-check-targets: ");
  });
});

describe("what is handed over", () => {
  test("only the two keys, with the targets joined by single spaces", () => {
    expect(
      handoffData(
        given(PROXY, "api=10.96.0.30:3000   authorizer=10.96.0.31:3100\n"),
      ),
    ).toEqual({
      data: {
        PROXY,
        CLOSED: "api=10.96.0.30:3000 authorizer=10.96.0.31:3100",
      },
    });
  });
});
