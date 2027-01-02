import {
  type AgentCharacter,
  DEFAULT_USER_LOCALE,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SessionCatalog } from "../../catalog/index.ts";
import { sessionUrlOf } from "../../sessions/index.ts";
import { isGitHubCom } from "../ports/forge.ts";
import type { SessionAttributionStore } from "../ports/session-attribution.ts";
import { breakReferences } from "./pull-request-text.ts";

/**
 * Where GitHub fetches an agent's face. It asks without a login, so the
 * pictures are on the public docs site (`apps/docs/src/app/agent-face`), and a
 * posted text holds the address for good: it may not change.
 */
const FACE_BASE = "https://jeongjaesoon.github.io/werft/agent-face";

const VIEW_SESSION: Record<UserLocale, string> = {
  ko: "세션 보기",
  en: "View session",
  ja: "セッションを見る",
};

const faceUrl = ({ kind, color }: AgentCharacter) =>
  `${FACE_BASE}/${kind}-${color}.svg`;

/** An agent's name as plain text in one line of Markdown, notifying no one. */
const plainName = (name: string) =>
  breakReferences(name.replace(/\s+/g, " ").trim()).replace(
    /[!-/:-@[-`{-~]/g,
    "\\$&",
  );

/** The first line of a text the App writes: which agent it is from. */
export function agentLine(input: {
  agent: { name: string; character: AgentCharacter };
  sessionUrl: string | null;
  /** Off where GitHub cannot fetch it: an Enterprise Server's own network. */
  face: boolean;
}): string {
  const { agent, sessionUrl } = input;
  const face = input.face
    ? `<img src="${faceUrl(agent.character)}" width="24" height="24" alt="" align="top"> `
    : "";
  const link =
    sessionUrl === null
      ? ""
      : ` · [${VIEW_SESSION[DEFAULT_USER_LOCALE]}](<${sessionUrl}>)`;
  return `${face}**${plainName(agent.name)}**${link}`;
}

// The shape above, whatever name it has: one read off GitHub and sent back, or
// one the agent wrote itself. A bold line with neither face nor link is text.
const LINE = new RegExp(
  `^(?:<img [^>]*> ?\\*\\*.+\\*\\*(?: · \\[[^\\]]+\\]\\(\\S+\\))?|\\*\\*.+\\*\\* · \\[(?:${Object.values(VIEW_SESSION).join("|")})\\]\\(\\S+\\))[ \\t]*$`,
);

/** `text` without the agent lines it opens with. */
export function withoutAgentLine(text: string): string {
  let at = 0;
  let from = 0;
  while (at < text.length) {
    const end = text.indexOf("\n", at);
    const next = end === -1 ? text.length : end + 1;
    const line = text.slice(at, next).trim();
    at = next;
    if (LINE.test(line)) from = at;
    else if (line !== "") break;
  }
  return from === 0 ? text : text.slice(from).trimStart();
}

export const withAgentLine = (line: string, text: string) =>
  [line, text].filter((part) => part !== "").join("\n\n");

/** A body on GitHub that opens with an agent's line, with `line` in its place. */
export function renamedAgentLine(line: string, body: string): string {
  const rest = withoutAgentLine(body);
  return rest === body ? body : withAgentLine(line, rest);
}

export type AgentLineOf = (at: {
  sessionId: string;
  repositoryId: string;
}) => Promise<string>;

/** The line of a session's agent as it is named now; empty without one. */
export function createAgentLineOf(deps: {
  attribution: Pick<SessionAttributionStore, "attribution">;
  catalog: SessionCatalog;
  consoleOrigin: string | null;
}): AgentLineOf {
  return async ({ sessionId, repositoryId }) => {
    const agent = (await deps.attribution.attribution(sessionId))?.agent;
    if (agent == null) return "";
    const { repositories } = deps.catalog;
    const url = Object.hasOwn(repositories, repositoryId)
      ? repositories[repositoryId]?.url
      : undefined;
    return agentLine({
      agent,
      sessionUrl: sessionUrlOf(deps.consoleOrigin, sessionId),
      face: url !== undefined && isGitHubCom(url),
    });
  };
}
