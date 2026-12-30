import { afterAll, expect, test } from "bun:test";
import {
  Api,
  bash,
  deleteMadeAgents,
  e2eStack,
  scripted,
} from "../e2e/client.ts";

/**
 * What a worker reaches through the egress proxy on the compose stack: the
 * proxy refuses a private address (the cloud metadata address, a 10/8 one),
 * and the repository's private host, which the stack's
 * EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST names (infra/compose.core.yml), answers.
 */
const stack = await e2eStack();
const api = new Api(stack);
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;

const PRIVATE = [
  "http://169.254.169.254/latest/meta-data/",
  "http://10.0.0.1/",
];

// The Bash tool may run without the worker's proxy variables; PID 1 has them.
// Each call takes its own connection, as alpha-path.e2e.ts explains.
const probe = [
  'e=$(tr "\\0" "\\n" < /proc/1/environ)',
  'P="${HTTP_PROXY:-$(printf "%s\\n" "$e" | sed -n "s/^HTTP_PROXY=//p" | head -n 1)}"',
  'export HTTP_PROXY="$P" http_proxy="$P"',
  `bun -e 'for (const u of ${JSON.stringify(PRIVATE)}) { const s = await fetch(u, { keepalive: false, signal: AbortSignal.timeout(15000) }).then((r) => r.status, (e) => "error_" + (e.code ?? e.name)); console.log("egress " + u + " status=" + s); }'`,
  "head=$(git ls-remote origin HEAD 2>&1 | cut -c1-40)",
  'echo "allowlisted head=$head"',
].join("\n");

test(
  "the proxy refuses a private address and lets the allowlisted repository host answer",
  async () => {
    const created = await api.createSession(
      scripted("cs-egress-1", [bash(probe)], "probed"),
    );
    expect(created.status).toBe(201);
    const sessionId = created.body.session_id;
    expect((await api.settleAllowing(sessionId, "1")).status).toBe("completed");
    const result = JSON.stringify(
      (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" && event.data.turn_id === "1",
        )
      ).at(-1)?.data.data,
    );
    console.log(`egress probe: ${result}`);
    for (const url of PRIVATE) {
      // The proxy's own refusal: a 4xx answer, not a reached host or a timeout.
      expect(result).toMatch(new RegExp(`egress ${url} status=403`));
    }
    expect(result).toMatch(/allowlisted head=[0-9a-f]{40}/);
  },
  TIMEOUT,
);

// Prints counts, a status and the proxy's reason, never what a file holds.
const packages = String.raw`bun -e '
  import { readdirSync, readFileSync } from "node:fs";
  const token = /we[k]_[A-Za-z0-9_-]{20,}/;
  const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
  const home = process.env.HOME;
  const files = readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => read(entry.parentPath + "/" + entry.name));
  const environments = readdirSync("/proc").filter((name) => /^\d+$/.test(name))
    .map((pid) => read("/proc/" + pid + "/environ")).filter(Boolean);
  const registry = /^registry=(.+)$/m.exec(read(home + "/.npmrc"))?.[1] ?? "";
  const answer = await fetch(registry + "left-pad", { keepalive: false });
  console.log("packages files=%d environments=%d held=%d host=%s status=%d refusal=%s",
    files.filter(Boolean).length, environments.length,
    [...files, ...environments].filter((text) => token.test(text)).length,
    new URL(registry).hostname, answer.status,
    JSON.parse(answer.headers.get("x-werft-refusal") ?? "null")?.error.code ?? "none");
'`;

test(
  "the packages token stays with the worker, and a package manager's read still meets the proxy's own check",
  async () => {
    // An agent made in a new installation has the registries on.
    const off = await fetch(`${stack.apiUrl}/v1/agents/${stack.agentId}`, {
      method: "PATCH",
      headers: {
        cookie: stack.approveCookie ?? "",
        "content-type": "application/json",
        "x-requested-with": "werft-web",
      },
      body: JSON.stringify({ packages_enabled: false }),
    });
    expect(off.status).toBe(200);
    const created = await api.createSession(
      scripted("cs-packages-1", [bash(packages)], "probed"),
    );
    expect(created.status).toBe(201);
    const sessionId = created.body.session_id;
    expect((await api.settleAllowing(sessionId, "1")).status).toBe("completed");
    const result = JSON.stringify(
      (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" && event.data.turn_id === "1",
        )
      ).at(-1)?.data.data,
    );
    const report =
      /packages files=(\d+) environments=(\d+) held=(\d+) host=(\S+) status=(\d+) refusal=(\w+)/.exec(
        result,
      );
    if (report === null) throw new Error("no packages probe counters");
    console.log(report[0]);
    const [, read, environments, held, host, status, refusal] = report;
    // Four configuration files at least, and some process beside the probe.
    expect(Number(read)).toBeGreaterThanOrEqual(4);
    expect(Number(environments)).toBeGreaterThan(1);
    // The agent has the registries off, which the authorizer says only to a
    // token it knows.
    expect({ held, host, status, refusal }).toEqual({
      held: "0",
      host: "127.0.0.1",
      status: "403",
      refusal: "packages_off",
    });
  },
  TIMEOUT,
);
