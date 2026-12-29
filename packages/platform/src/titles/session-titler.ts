import { mint, WIRE_VALUES, type WorkspaceRulesOf } from "@werft-ai/system";
import {
  type CatalogConnection,
  connectionOf,
  type SessionCatalog,
  SMALL_CALL_PATH,
  smallCallBody,
  smallCallHeaders,
  smallCallText,
  smallCallUrl,
} from "../catalog/index.ts";
import type { OutboundHttp } from "../ports/outbound-http.ts";
import { hashToken } from "../token-hash.ts";
import { chatTextWithoutNames } from "./nameless-text.ts";
import type { SessionTitleStore } from "./ports/session-title-store.ts";
import { titlesFor } from "./session-title.ts";

export const TITLE_TOKEN_PREFIX = WIRE_VALUES.titleToken.prefix;
// Long enough for one short Messages call through the proxy, short enough
// that a request whose API died mid-call stops authorizing soon after.
const TITLE_TOKEN_TTL_MS = 2 * 60_000;
// Under the proxy's 30s regrant: the token is used up by the first grant,
// so an exchange still open then is cut.
const TITLE_CALL_TIMEOUT_MS = 25_000;
const TITLE_MAX_TOKENS = 64;
// The one call a title token may make; the proxy holds it to these.
export const titleRequestLimits = (model: string) => ({
  path: SMALL_CALL_PATH,
  model,
  max_tokens: TITLE_MAX_TOKENS,
});
// What of the first turn the model is shown; a title needs the gist only.
const EXCERPT_CHARS = 2_000;

const TITLE_SYSTEM =
  "You name conversations. Write a title for the conversation the user shows you: at most eight words, in the language the user wrote in, plain text, no quotes and no ending punctuation. Never name a person or a channel in it: people who may not know them read it. Reply with the title inside <title></title> tags and nothing else: no label, no explanation.";

/**
 * Names a session after its first turn, through the egress proxy's provider
 * route like any of the session's model calls: the proxy puts the connection's
 * credential on it and reports what it used, so the cost lands on the
 * session. Whatever goes wrong, the title cut from the first message stays.
 */
export function createSessionTitler(deps: {
  store: SessionTitleStore;
  catalog: SessionCatalog;
  // The proxy's credential listener, e.g. http://egress-proxy:3129.
  egressUrl: string;
  /** Held to the egress proxy's host alone. */
  http: OutboundHttp;
  /** Absent, a title is checked by Werft's own rules alone. */
  rulesOf?: WorkspaceRulesOf;
  now?: () => Date;
  onError?: (error: unknown, context: { sessionId: string }) => void;
}) {
  const now = deps.now ?? (() => new Date());

  async function call(token: string, model: string, prompt: string) {
    const response = await deps.http({
      url: smallCallUrl(deps.egressUrl),
      method: "POST",
      headers: smallCallHeaders(token),
      body: smallCallBody({
        model,
        maxTokens: TITLE_MAX_TOKENS,
        system: TITLE_SYSTEM,
        messages: [{ role: "user", content: prompt }],
      }),
      timeoutMs: TITLE_CALL_TIMEOUT_MS,
    });
    if (response.status < 200 || response.status > 299) {
      throw new Error(`title call answered ${response.status}`);
    }
    return titleOf(JSON.parse(response.text));
  }

  return {
    /**
     * Never rejects: the caller has already answered the worker and has no
     * one to report to.
     */
    async afterFirstTurn(input: {
      sessionId: string;
      attemptId: string;
    }): Promise<"applied" | "kept" | "skipped"> {
      const token = mint("titleToken");
      const tokenHash = hashTitleToken(token);
      let issued: Awaited<ReturnType<SessionTitleStore["issueAtomic"]>>;
      try {
        issued = await deps.store.issueAtomic({
          ...input,
          tokenHash,
          ttlMs: TITLE_TOKEN_TTL_MS,
        });
      } catch (error) {
        deps.onError?.(error, input);
        return "skipped";
      }
      if (issued.outcome === "skipped") return "skipped";
      let title: string | null = null;
      try {
        const run = titleRun(deps.catalog, issued);
        if (run === null) throw new Error("the session's connection is gone");
        const said = await call(
          token,
          run.model,
          promptOf(issued.message, issued.result),
        );
        const titleIn = await titlesFor(deps.rulesOf, {
          sessionId: input.sessionId,
        });
        title = said === null ? null : await titleIn(said);
      } catch (error) {
        deps.onError?.(error, input);
      }
      try {
        const settled = await deps.store.settleAtomic({
          tokenHash,
          title,
          now: now(),
        });
        return settled.outcome;
      } catch (error) {
        deps.onError?.(error, input);
        return "kept";
      }
    },
  };
}

export type SessionTitler = ReturnType<typeof createSessionTitler>;

export const hashTitleToken = hashToken;

/**
 * The connection and model a session's title call runs on: the session's
 * own, over a connection the catalog still holds. Null otherwise.
 */
export function titleRun(
  catalog: Pick<SessionCatalog, "connections">,
  session: { connectionId: string | null; model: string | null },
): { connection: CatalogConnection; model: string } | null {
  if (session.connectionId === null || session.model === null) return null;
  const connection = connectionOf(catalog, session.connectionId);
  if (!connection) return null;
  return { connection, model: session.model };
}

function excerpt(text: string): string {
  return text.length <= EXCERPT_CHARS
    ? text
    : `${text.slice(0, EXCERPT_CHARS)}…`;
}

function promptOf(message: string, result: string | null): string {
  const parts = [`<user>\n${excerpt(chatTextWithoutNames(message))}\n</user>`];
  if (result !== null && result.trim() !== "") {
    parts.push(
      `<assistant>\n${excerpt(chatTextWithoutNames(result))}\n</assistant>`,
    );
  }
  return parts.join("\n");
}

/**
 * The text inside the answer's <title> tag, before it is cut to a title, or
 * null when there is no tag. Untagged text is never a title: a model
 * that explains itself instead of answering would otherwise leak that
 * explanation into the session name.
 */
export function titleOf(answer: unknown): string | null {
  const text = smallCallText(answer);
  if (text === null) return null;
  // Exactly one single-line tag: several tags or a multi-line body mean the
  // model was thinking aloud, and which part is the title cannot be told.
  const tags = [...text.matchAll(/<title>([^<]*)<\/title>/g)];
  const line = tags.length === 1 ? (tags[0]?.[1] ?? "").trim() : "";
  if (line === "" || line.includes("\n")) return null;
  const unquoted = line.replace(/^[\s"'`“”‘’「」]+|[\s"'`“”‘’「」.。]+$/g, "");
  return unquoted;
}
