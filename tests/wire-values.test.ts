import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  generatePasswordResetToken,
  generateWebSessionToken,
} from "../apps/control-host/src/api/auth.ts";
import { generateApiKey } from "../apps/control-host/src/api/keys.ts";
import { generateInviteToken } from "../apps/control-host/src/api/routes/access-control/invites.ts";
import { egressTraceIdOf } from "../apps/egress-proxy/src/denial-report.ts";
import type { ClaimedJudgment } from "../packages/platform/src/achievements/achievement-judgment-store.ts";
import { issueJudgmentToken } from "../packages/platform/src/achievements/judgment-token.ts";
import { pkcePair } from "../packages/platform/src/extensions/mcp/remote.ts";
import {
  generateEgressToken,
  issueEgressTraceId,
} from "../packages/platform/src/workers/egress-tokens.ts";
import { egressTraceCredentialsOf } from "../packages/runtime-core/src/egress-trace.ts";
import {
  mint,
  WIRE_VALUES,
  type WireValueName,
  type WireValueShape,
} from "../packages/system/src/wire-values.ts";
import { isProductSource } from "./table-writes.ts";

describe("values already handed out", () => {
  // Written out, not read off the definition: an install holds the hashes of
  // these, and a mixed-version one reads them by how they start.
  test("each issuer hands out the shape written here", async () => {
    const judgment = await issueJudgmentToken(
      { issueToken: async () => true },
      {} as ClaimedJudgment,
    );
    const issued = {
      werft_: generateApiKey(),
      aps_: generateWebSessionToken(),
      apr_: generatePasswordResetToken(),
      apv_: generateInviteToken(),
      wep_: generateEgressToken("provider"),
      wer_: generateEgressToken("repository"),
      weo_: generateEgressToken("object_store"),
      wem_: generateEgressToken("mcp"),
      wek_: generateEgressToken("packages"),
      "egress-trace-": issueEgressTraceId({ egress_start_bind: true }),
      wej_: judgment,
      "": pkcePair().verifier,
      // Their issuers need a database.
      apb_: mint("setupToken"),
      wln_: mint("launchToken"),
      wsc_: mint("runToken"),
      wrt_: mint("conversationRuntimeToken"),
      wct_: mint("conversationTurnToken"),
      wec_: mint("conversationCallToken"),
      wet_: mint("titleToken"),
    };
    const odd = Object.entries(issued).filter(
      ([prefix, value]) =>
        !new RegExp(`^${prefix}[A-Za-z0-9_-]{43}$`).test(value ?? ""),
    );
    expect(odd.map(([prefix]) => prefix)).toEqual([]);
    expect(mint("conversationRelayKey")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the proxy reads back each shape of a trace id the worker writes", () => {
    const { prefix, reads } = WIRE_VALUES.egressTraceId;
    const lost = [prefix, ...reads].filter((start) => {
      const trace = `${start}${randomBytes(32).toString("base64url")}`;
      const { username, password } = egressTraceCredentialsOf(trace);
      const field = `Basic ${btoa(`${username}:${password}`)}`;
      return egressTraceIdOf(field) !== trace;
    });
    expect(lost).toEqual([]);
  });
});

describe("the one definition", () => {
  const root = join(import.meta.dir, "..");

  // What a table row says of a value, and what the definition says of it.
  type Said = { made: string; reads: string[]; masked: boolean };

  /** The rows of the tables that name a definition entry. */
  function documented(): [string, Said][] {
    const page = readFileSync(
      join(root, "docs/architecture/wire-values.md"),
      "utf8",
    );
    const shapesIn = (text = "") =>
      [...text.matchAll(/`([^`]+)`/g)].map(([, shape = ""]) => shape);
    return page
      .split("\n")
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .flatMap((cells): [string, Said][] => {
        const [, , code = "", shape = ""] = cells;
        const name = /^`(\w+)`$/.exec(code)?.[1];
        if (name === undefined || cells.length !== 9) return [];
        const [made, reads] = shape.split("읽기만:");
        return [
          [
            name,
            {
              made: shapesIn(made).join(),
              reads: shapesIn(reads),
              masked: cells[7]?.startsWith("가림") ?? false,
            },
          ],
        ];
      });
  }

  const AFTER_PREFIX: Partial<Record<WireValueName, string>> = {
    attemptId: "<uuid>",
    executionId: "<uuid>",
    approvalRequestId: "<uuid>",
    eventCursor: "<36진수>",
    conversationRelayKey: "<64자 16진수>",
    telemetryRelayKey: "<64자 16진수>",
    builtinMcpGrant: "<내용>.<서명>",
  };

  test("the document's tables say what the definition says, one row for each value", () => {
    const defined = Object.entries<WireValueShape>(WIRE_VALUES).map(
      ([name, { prefix, reads = [], masked }]): [string, Said] => {
        const rest = AFTER_PREFIX[name as WireValueName] ?? "<43자>";
        return [
          name,
          {
            made: `${prefix}${rest}`,
            reads: reads.map((start) => `${start}${rest}`),
            masked,
          },
        ];
      },
    );
    const byName = (a: [string, Said], b: [string, Said]) =>
      a[0] < b[0] ? -1 : 1;
    expect(documented().sort(byName)).toEqual(defined.sort(byName));
  });

  // Random bytes that are no token, one reason for each draw in the file.
  const NOT_TOKENS: Record<string, string[]> = {
    "apps/control-host/src/api/auth-attempts.ts": [
      "the key the attempt counters are hashed with",
    ],
    "apps/control-host/src/api/auth.ts": [
      "a password nobody has, hashed so an unknown user takes as long",
    ],
    "apps/control-host/src/api/oidc/flow-cookie.ts": ["a cipher's nonce"],
    "apps/control-host/src/monitoring/pipeline.ts": [
      "a test span's trace id",
      "a test span's own id",
    ],
    "apps/worker/src/extension-bundles.ts": ["a folder name", "a folder name"],
    "apps/worker/src/instruction-files.ts": ["a folder name"],
    "packages/adapters/chat/slack/src/slack-channel-search.ts": [
      "the ID of a search kept in memory",
    ],
    "packages/db/src/app-role.ts": ["a password's salt"],
    "packages/db/src/conversations/conversation-call-store.ts": [
      "a hash no token has, for a call that is given none",
    ],
    "packages/db/src/sessions/archive-objects.ts": ["an object's name"],
    "packages/db/src/sessions/audit-export-key.ts": [
      "the key the audit export's marks are proved with",
    ],
    "packages/db/src/sessions/workspace-stamp.ts": [
      "a mark that tells one kept workspace from another",
    ],
    "packages/platform/src/github/service/github-app-service.ts": [
      "the end of a suggested app name",
    ],
    "packages/platform/src/secrets/secret-cipher.ts": ["a cipher's nonce"],
    "packages/platform/src/secrets/wrapped-key-box.ts": [
      "the key one stored value is sealed under",
    ],
    "packages/platform/src/workers/egress-ca-x509.ts": [
      "a certificate's serial number",
    ],
  };

  test("no other product code draws the random bytes of a token", () => {
    const draws = /\b(?:randomBytes|randomFill(?:Sync)?|getRandomValues)\(/g;
    const files = [
      ...new Bun.Glob("{apps,packages}/**/*.{ts,tsx}").scanSync(root),
    ];
    const found = files
      .filter(isProductSource)
      .filter(
        (file) =>
          !/(^|\/)(node_modules|dist|\.next)\//.test(file) &&
          file !== "packages/system/src/wire-values.ts" &&
          !file.startsWith("packages/testkit/"),
      )
      .map((file): [string, number] => [
        file,
        readFileSync(join(root, file), "utf8").match(draws)?.length ?? 0,
      ])
      .filter(([, count]) => count > 0);
    // Red here: make the token with `mint()`. Only when the bytes are no
    // token, add the file and the reason above.
    expect(Object.fromEntries(found)).toEqual(
      Object.fromEntries(
        Object.entries(NOT_TOKENS).map(([file, why]) => [file, why.length]),
      ),
    );
  });
});
