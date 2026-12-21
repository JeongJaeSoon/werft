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
const api = new Api(await e2eStack());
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
      expect(result).toMatch(new RegExp(`egress ${url} status=4\\d\\d`));
    }
    expect(result).toMatch(/allowlisted head=[0-9a-f]{40}/);
  },
  TIMEOUT,
);
