import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { $ } from "bun";
import ts from "typescript";

// Every place of the product that seals, opens or derives from the
// installation's key, and what for. All of them are handed the box; how it
// keeps a value is known in one file. A new place fails here until it is
// listed, so its writer sees what the others do.

const repo = join(import.meta.dir, "..");

/** What a place calls to seal, open or derive. */
const OPERATIONS = new Set([
  "createPostgresEgressCaStore",
  "createPostgresSecretStore",
  "derivedKey",
  "needSecretsInTx",
  "openSecret",
  "openSecretStamped",
  "openSecretsOf",
  "openWithKey",
  "readSecretInTx",
  "sealSecret",
  "sealWithKey",
  "secretTransaction",
  "transactionWithKeys",
  "useKey",
  "withKeysAtHand",
  "writeSecretInTx",
]);
/** A file that names one of these is handed the box or passes it on. */
const BOX_TYPES = new Set(["SecretBox", "KeysAtHand"]);

/** `calls` is how many times the file calls one of OPERATIONS. */
type Place = { calls: number; for: string };

const at = (calls: number, what: string): Place => ({ calls, for: what });

const PLACES: Readonly<Record<string, Place>> = {
  // What the box itself is made of.
  "packages/platform/src/secrets/secret-cipher.ts": at(
    5,
    "the box's shape, the sealing itself, and the key that seals everything",
  ),
  "packages/platform/src/secrets/wrapped-key-box.ts": at(
    3,
    "a key of its own for each value, wrapped by a key service",
  ),
  "apps/control-host/src/wiring/secret-box.ts": at(
    2,
    "makes the box at the start, and moves values to another key",
  ),

  // Stored values.
  "packages/db/src/secrets/secret-values.ts": at(
    6,
    "every stored value: write, read, and the transaction around them",
  ),
  "packages/db/src/secrets/master-key-rewrap.ts": at(
    6,
    "moves stored values, the egress authority's key and queued turns",
  ),
  "packages/db/src/conversations/master-key-rewrap.ts": at(
    0,
    "names every table a move of the key goes through",
  ),
  "packages/db/src/access-control/login-providers.ts": at(
    13,
    "login providers' client secrets, and the consent Google's accounts are read by",
  ),
  "packages/db/src/surface/access-ends-stores.ts": at(
    0,
    "hands the box to the stores that follow a login provider's accounts",
  ),
  "apps/control-host/src/wiring/login-providers.ts": at(
    0,
    "hands the box to login providers' stores",
  ),
  "packages/db/src/extensions/api-connections/api-connections.ts": at(
    4,
    "API connections' secrets",
  ),
  "packages/db/src/extensions/api-connections/store.ts": at(
    0,
    "hands the box to API connections' secrets",
  ),
  "packages/db/src/extensions/mcp/workspace-mcp.ts": at(
    32,
    "MCP servers' tokens, OAuth client secrets and service account keys",
  ),
  "packages/db/src/extensions/mcp/workspace-mcp-service-account.ts": at(
    1,
    "stores the key an MCP server's service account signs in with, and its first token",
  ),
  "packages/db/src/secrets/token-revocations.ts": at(
    3,
    "tokens taken out of MCP connections, until their services revoke them",
  ),
  "packages/db/src/github/github-apps.ts": at(
    8,
    "GitHub Apps' private keys, webhook and client secrets",
  ),
  "packages/db/src/github/github-oauth.ts": at(
    2,
    "the client secret GitHub accounts are linked with",
  ),
  "packages/db/src/github/github-packages.ts": at(
    4,
    "the GitHub Packages token",
  ),
  "packages/db/src/monitoring/store.ts": at(
    6,
    "what the server's monitoring data is sent with",
  ),
  "apps/control-host/src/wiring/monitoring.ts": at(
    0,
    "hands the box to the monitoring connection's store",
  ),
  "packages/db/src/sessions/installation-settings.ts": at(
    4,
    "installation settings' credentials, such as model connections' keys",
  ),
  "packages/db/src/sessions/settings-document.ts": at(
    2,
    "credentials in a settings document that is brought in",
  ),
  "packages/db/src/surface/slack-app-cleanups.ts": at(
    2,
    "a removed Slack app's tokens",
  ),
  "packages/db/src/surface/slack-apps.ts": at(
    10,
    "Slack apps' tokens, signing and client secrets",
  ),
  "packages/db/src/surface/slack-card-token.ts": at(
    2,
    "the token a deleted agent's cards are ended with",
  ),
  "packages/db/src/surface/slack-config-tokens.ts": at(
    5,
    "the Slack app configuration token",
  ),
  "packages/db/src/surface/slack-system-app.ts": at(
    4,
    "the workspace Slack app's tokens and secrets",
  ),
  "packages/db/src/sessions/web-address-key.ts": at(
    3,
    "the key the assistant's web addresses are compared with, made as the assistant is turned on",
  ),
  "packages/db/src/surface/assistant-stores.ts": at(
    0,
    "hands the box to the store that turns the assistant on",
  ),
  "apps/control-host/src/api/agent-setting-routes.ts": at(
    0,
    "hands the box to turning the assistant on",
  ),
  "apps/control-host/src/wiring/egress-ledgers.ts": at(
    0,
    "keeps the web addresses the proxy tells of",
  ),
  "apps/control-host/src/wiring/waits.ts": at(
    0,
    "keeps the web addresses in a person's answers",
  ),
  "apps/control-host/src/wiring/web-read.ts": at(
    0,
    "compares a web address the assistant asks to read",
  ),
  "packages/db/src/sessions/egress-ca.ts": at(
    3,
    "the egress authority's private key",
  ),
  "apps/control-host/src/api/egress/egress-destination-routes.ts": at(
    1,
    "the egress authority's store",
  ),
  "apps/control-host/src/api/egress/egress-forward.ts": at(
    1,
    "the egress authority's store, to sign for a host",
  ),
  "apps/control-host/src/api/gateway-wiring.ts": at(
    1,
    "the egress authority's store, for a session's trust",
  ),

  // Keys of one use.
  "packages/db/src/conversations/conversation-turn-queue.ts": at(
    7,
    "a queued turn's text, sealed until it is taken",
  ),
  "packages/db/src/conversations/routine-run-turns.ts": at(
    1,
    "a routine's turn as it is queued",
  ),
  "packages/db/src/conversations/turn-words.ts": at(
    0,
    "a queued turn's text, for whoever may see it",
  ),
  "packages/db/src/conversations/handoff-turns.ts": at(
    0,
    "a running turn's ask, kept with the work it hands on",
  ),
  "apps/control-host/src/wiring/handoffs.ts": at(
    0,
    "hands the box to the turns that hand work on",
  ),
  "packages/db/src/surface/edited-texts.ts": at(
    3,
    "the text of a Slack message edited before it was taken, sealed until it is taken or its time is up",
  ),
  "packages/platform/src/secrets/search-pass.ts": at(
    3,
    "the pass a channel search is made with",
  ),
  "packages/platform/src/secrets/view-note-seals.ts": at(
    1,
    "the signature on what a window in Slack notes",
  ),
  "packages/platform/src/extensions/api-connections/stand-in.ts": at(
    1,
    "the stand-in a session has for an API connection's secret",
  ),
  "packages/platform/src/extensions/api-connections/request-service.ts": at(
    0,
    "checks a stand-in",
  ),
  "packages/db/src/extensions/api-connections/requests.ts": at(
    0,
    "opens the secret a checked stand-in is for",
  ),
  "packages/db/src/sessions/worker-unit-of-work.ts": at(
    0,
    "gives a session its stand-ins",
  ),
  "packages/db/src/sessions/repository-commands.ts": at(
    0,
    "takes the key those stand-ins are made with, before the claim",
  ),
  "apps/control-host/src/api/egress/egress-authorizer.ts": at(
    2,
    "signs the grants for GitHub's MCP server and Werft's own",
  ),
  "apps/control-host/src/api/egress/git-push.ts": at(1, "signs push grants"),
  "apps/control-host/src/wiring/pushes.ts": at(0, "checks push grants"),
  "apps/control-host/src/api/assembly/access.ts": at(1, "Slack's secrets"),
  "apps/control-host/src/wiring/sign-in.ts": at(
    3,
    "the keys of sign-in attempts and login cookies",
  ),

  // Slack's work, which opens an app's token or a queued turn.
  "apps/control-host/src/slack/role.ts": at(
    0,
    "opens the key the Slack role's passes read with",
  ),
  "apps/control-host/src/slack/pass/inbox.ts": at(
    0,
    "the text of an edited Slack message, sealed as the inbox keeps it",
  ),
  "apps/control-host/src/slack/pass/calls.ts": at(
    2,
    "what the steps of a pass call Slack with",
  ),
  "apps/control-host/src/slack/session-handler.ts": at(
    1,
    "what a Slack message is handled with",
  ),
  "apps/control-host/src/slack/conversation-tasks.ts": at(
    2,
    "starts the work a mention turn decided on",
  ),
  "apps/control-host/src/slack/mention-turn-endings.ts": at(
    0,
    "ends mention turns, and queues their text again",
  ),
  "apps/control-host/src/slack/routine-runs.ts": at(
    3,
    "runs routines and posts what came of them",
  ),
  "apps/control-host/src/slack/account-asks.ts": at(
    1,
    "asks a requester about their own account",
  ),
  "apps/control-host/src/slack/app-cleanups.ts": at(
    0,
    "removes Slack apps whose agent is gone",
  ),
  "apps/control-host/src/slack/channel-introductions.ts": at(
    1,
    "introduces an agent in a channel",
  ),
  "apps/control-host/src/slack/channel-kind-check.ts": at(
    1,
    "checks a channel's kind",
  ),
  "apps/control-host/src/slack/follow-up-wakes.ts": at(
    0,
    "queues a follow-up's turn",
  ),
  "apps/control-host/src/slack/look-around-channels.ts": at(
    0,
    "queues a look around a channel",
  ),
  "apps/control-host/src/slack/publish-notices.ts": at(
    1,
    "tells who is to know of a published agent",
  ),
  "apps/control-host/src/slack/routine-digests.ts": at(
    1,
    "asks Slack who shares the channel a routine digest goes to",
  ),
  "apps/control-host/src/slack/session-services.ts": at(
    2,
    "what a session does in Slack",
  ),
  "apps/control-host/src/slack/welcome-sweep.ts": at(1, "welcomes members"),
  "apps/control-host/src/wiring/channel-reading.ts": at(
    1,
    "opens a channel search's pass, and asks Slack who shares a channel",
  ),
  "apps/control-host/src/wiring/private-channel-heard.ts": at(
    1,
    "asks Slack again what a channel heard to be private is",
  ),
  "apps/control-host/src/wiring/person-routine-runs.ts": at(
    1,
    "a routine's result to its person's direct message",
  ),
  "apps/control-host/src/wiring/sent-files.ts": at(
    0,
    "posts the files an agent sends",
  ),
  "apps/control-host/src/wiring/slack-api.ts": at(
    0,
    "a session's calls to Slack",
  ),
  "apps/control-host/src/wiring/slack-home.ts": at(1, "the app's home tab"),
  "apps/control-host/src/wiring/slack-system-app.ts": at(
    0,
    "the workspace Slack app",
  ),
  "packages/db/src/surface/conversation-routes.ts": at(
    0,
    "a queued turn's text, beside its route",
  ),
  "packages/db/src/surface/conversation-tasks.ts": at(
    0,
    "a queued turn's text, as a task's request",
  ),
  "packages/db/src/surface/web-tasks.ts": at(
    0,
    "a queued web turn's text, as its work's request",
  ),
  "packages/db/src/surface/mention-turn-retries.ts": at(
    0,
    "a queued turn's text, to answer it again",
  ),
};

/** Names of one way of keeping values, and the only files that may say them. */
const KNOWS_THE_WAY: Readonly<Record<string, readonly string[]>> = {
  "@aws-sdk/client-kms": ["apps/control-host/src/wiring/aws-key-wrapper.ts"],
  "./aws-key-wrapper.ts": ["apps/control-host/src/wiring/secret-box.ts"],
  SecretKey: [
    "apps/control-host/src/wiring/secret-box.ts",
    "packages/platform/src/secrets/secret-cipher.ts",
  ],
  wrappedKeyBox: [
    "apps/control-host/src/wiring/secret-box.ts",
    "packages/platform/src/secrets/wrapped-key-box.ts",
  ],
  readKeyCustody: [
    "apps/control-host/src/wiring/secret-box.ts",
    "packages/db/src/secrets/key-custody.ts",
  ],
  openSecretBox: [
    "apps/control-host/src/api/assembly/databases.ts",
    "apps/control-host/src/slack/role.ts",
    "apps/control-host/src/wiring/secret-box.ts",
  ],
  moveToKey: [
    "apps/control-host/src/cli/master-key-rewrap.ts",
    "apps/control-host/src/wiring/secret-box.ts",
  ],
};

type Read = { calls: number; words: Set<string> };

/** The operations a file calls, and every name and text it says. */
function read(source: string): Read {
  const file = ts.createSourceFile(
    "x.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const words = new Set<string>();
  let calls = 0;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      words.add(node.text);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : null;
      if (name !== null && OPERATIONS.has(name)) calls += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { calls, words };
}

const isProduct = (path: string) =>
  /^(apps|packages)\/.*\.tsx?$/.test(path) &&
  !/\.test\.tsx?$|\.d\.ts$|\/(testing|test-support|migrations)\/|^packages\/testkit\//.test(
    path,
  );
/** Files that only hand the names on. */
const isIndex = (path: string) => /\/(index|entry\/[^/]+)\.ts$/.test(path);

async function product(): Promise<Map<string, Read>> {
  const listed = await $`git ls-files --cached --others --exclude-standard`
    .cwd(repo)
    .text();
  const names = [...OPERATIONS, ...BOX_TYPES, ...Object.keys(KNOWS_THE_WAY)];
  const files = new Map<string, Read>();
  for (const path of listed.split("\n").filter(isProduct)) {
    const source = await Bun.file(join(repo, path))
      .text()
      .catch(() => "");
    if (names.some((name) => source.includes(name))) {
      files.set(path, read(source));
    }
  }
  return files;
}

describe("where secret values are handled", () => {
  test("[보안] every place that seals, opens or derives is listed, with what for", async () => {
    const found: Record<string, number> = {};
    for (const [path, { calls, words }] of await product()) {
      const named = [...BOX_TYPES].some((name) => words.has(name));
      if (calls > 0 || (named && !isIndex(path))) found[path] = calls;
    }
    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(PLACES).map(([path, { calls }]) => [path, calls]),
      ),
    );
  }, 60_000);

  test("[보안] only the start and the move know how values are kept", async () => {
    const files = await product();
    for (const [name, allowed] of Object.entries(KNOWS_THE_WAY)) {
      const found = [...files]
        .filter(([path, { words }]) => !isIndex(path) && words.has(name))
        .map(([path]) => path)
        .sort();
      expect({ name, found }).toEqual({ name, found: [...allowed].sort() });
    }
  }, 60_000);

  test("the reading catches a call by name and through the box", () => {
    const { calls, words } = read(
      [
        "await box.withKeysAtHand((keys) => openSecretsOf(db, keys));",
        'const key = () => box.useKey("x");',
        "// useKey() in a comment",
      ].join("\n"),
    );
    expect(calls).toBe(3);
    expect(words.has("openSecretsOf")).toBe(true);
  });
});
