import { describe, expect, test } from "bun:test";
import {
  generatePasswordResetToken,
  generateWebSessionToken,
} from "../apps/control-host/src/api/auth.ts";
import { generateApiKey } from "../apps/control-host/src/api/keys.ts";
import { generateInviteToken } from "../apps/control-host/src/api/routes/access-control/invites.ts";
import type { ClaimedJudgment } from "../packages/platform/src/achievements/achievement-judgment-store.ts";
import { issueJudgmentToken } from "../packages/platform/src/achievements/judgment-token.ts";
import { pkcePair } from "../packages/platform/src/extensions/mcp/remote.ts";
import {
  generateEgressToken,
  issueEgressReportToken,
} from "../packages/platform/src/workers/egress-tokens.ts";

describe("values already handed out", () => {
  // Written out, not read off the definition: an install holds the hashes of
  // these, and a mixed-version one reads them by how they start.
  test("each issuer hands out the shape it always did", async () => {
    const judgment = await issueJudgmentToken(
      { issueToken: async () => true },
      {} as ClaimedJudgment,
    );
    const issued = {
      csp_: generateApiKey(),
      aps_: generateWebSessionToken(),
      apr_: generatePasswordResetToken(),
      apv_: generateInviteToken(),
      wep_: generateEgressToken("provider"),
      wer_: generateEgressToken("repository"),
      weo_: generateEgressToken("object_store"),
      wem_: generateEgressToken("mcp"),
      wek_: generateEgressToken("packages"),
      wed_: issueEgressReportToken({ egress_start_bind: true }),
      wej_: judgment,
      "": pkcePair().verifier,
    };
    const odd = Object.entries(issued).filter(
      ([prefix, value]) =>
        !new RegExp(`^${prefix}[A-Za-z0-9_-]{43}$`).test(value ?? ""),
    );
    expect(odd.map(([prefix]) => prefix)).toEqual([]);
  });
});
