import {
  eventToolCall,
  eventToolResult,
  type ListTurnToolCallsResponse,
  type SessionId,
  type SseEvent,
  TOOL_CALL_TARGET_MAX,
  type ToolCallKind,
  type ToolCallLine,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
} from "../access-control/index.ts";
import type { DescribeToolCall } from "./event-codecs.ts";
import type { SessionReader } from "./ports/session-unit-of-work.ts";
import { viewerFor } from "./session-viewer.ts";

// One page of the turn's events at a time, so a turn of large tool inputs
// never sits in memory whole: only the lines made from it are kept.
const PAGE_ROWS = 200;
const PAGE_BYTES = 1024 * 1024;

// `NAME=value` before a command sets its environment, and may be a secret.
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Nothing masks secrets in what a turn's events show yet, so a command
 * line, which may carry a key or a token, shows only the command's name.
 */
function commandName(line: string): string | null {
  const word =
    line
      .split(/\s+/)
      .find((word) => word !== "" && !ENV_ASSIGNMENT.test(word)) ?? null;
  // A word with `=` that no shell reads as a setting (`MY-NAME=value`,
  // `'NAME=value'`) still holds its value.
  return word === null || word.includes("=") ? null : word;
}

const SCHEME_AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\//i;
// A `scheme:` that no authority follows, then slashes (`https:/host`,
// `//host`, `https:\\host`); `host:8080` and `user:pw@host` keep their colon.
const SCHEME_WITHOUT_AUTHORITY = /^(?:[a-z][a-z0-9+.-]*:(?=[/\\]))?[/\\]*/i;

// A host as the URL parser leaves it: an IDN arrives as punycode, an IPv6
// address in brackets.
const HOSTNAME = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])$/i;

// What a field known to hold a URL shows: where it goes, nothing else. Only
// the URL parser splits the value, so no spelling keeps a login, query or
// fragment; what it cannot read shows nothing.
function urlWithoutCredentials(target: string): string | null {
  const hasScheme = SCHEME_AUTHORITY.test(target);
  let url: URL;
  try {
    url = new URL(
      hasScheme
        ? target
        : `https://${target.replace(SCHEME_WITHOUT_AUTHORITY, "")}`,
    );
  } catch {
    return null;
  }
  // Text before a scheme (`"https://…`, `_x://…`, `1https:/…`) reads as the
  // host, and the login after it as the path: such a value shows nothing.
  if (!hasScheme && !HOSTNAME.test(url.hostname)) return null;
  if (url.pathname.includes("://")) return null;
  // `url.origin` is "null" for a scheme the URL standard does not call special.
  const shown = hasScheme
    ? `${url.protocol}//${url.host}${url.pathname}`
    : `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  return shown.includes("@") ? null : shown;
}

// A field that may hold words as well as a URL: words (a search query) stay
// as they are; a URL keeps where it goes, not the login or the query that may
// carry a key.
function withoutCredentials(target: string): string | null {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    // One token is a URL with no scheme.
    if (/\s/.test(target)) return target;
    const cut = target.search(/[?#]/);
    const kept = cut === -1 ? target : target.slice(0, cut);
    const slash = kept.indexOf("/");
    const at = kept.lastIndexOf("@", slash === -1 ? undefined : slash);
    return kept.slice(at + 1);
  }
  try {
    const url = new URL(target);
    // `url.origin` is "null" for a scheme the URL standard does not call special.
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

function shortened(text: string): string {
  if (text.length <= TOOL_CALL_TARGET_MAX) return text;
  const cut = text.slice(0, TOOL_CALL_TARGET_MAX);
  // Never half of a surrogate pair.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

export function shownTarget(
  kind: ToolCallKind,
  target: string | null,
  isUrl = false,
): string | null {
  if (target === null) return null;
  const line = target.trim().split("\n")[0]?.trim() ?? "";
  const shown =
    kind === "run"
      ? commandName(line)
      : kind === "web"
        ? isUrl
          ? urlWithoutCredentials(line)
          : withoutCredentials(line)
        : line;
  return shown ? shortened(shown) : null;
}

type OpenCall = { line: ToolCallLine; startedMs: number };

/**
 * The tool calls of one turn, one line each, oldest first, read from its
 * events whenever asked; nothing is stored. Whoever may read the turn may
 * read them, refused as `GET /v1/sessions/{id}/turns/{turn_id}` refuses.
 */
export function createTurnToolCallService(deps: {
  authorization: AuthorizationPolicy;
  reader: Pick<SessionReader, "getSession" | "readEvents">;
  describe: DescribeToolCall;
}) {
  const { authorization, reader, describe } = deps;

  function lineOf(
    runtimeKind: Parameters<DescribeToolCall>[0],
    frame: SseEvent,
    calls: Map<string, OpenCall>,
  ): ToolCallLine | null {
    const call = eventToolCall(frame.data.data);
    if (call === null || calls.has(call.id)) return null;
    const described = describe(runtimeKind, call);
    const line: ToolCallLine = {
      kind: described.kind,
      name: call.name,
      // A turn whose Slack message was deleted keeps no words of its own, nor
      // one whose files nobody is given what its tools were told.
      target:
        frame.data.source_deleted_at === undefined &&
        frame.data.files_withheld === undefined
          ? shownTarget(
              described.kind,
              described.target,
              described.targetIsUrl === true,
            )
          : null,
      is_error: null,
      started_at: frame.data.occurred_at,
      duration_ms: null,
    };
    calls.set(call.id, { line, startedMs: Date.parse(line.started_at) });
    return line;
  }

  function settle(frame: SseEvent, calls: Map<string, OpenCall>) {
    const result = eventToolResult(frame.data.data);
    const open = result === null ? undefined : calls.get(result.tool_call_id);
    if (result === null || open === undefined || open.line.duration_ms !== null)
      return;
    const ended = Date.parse(frame.data.occurred_at) - open.startedMs;
    open.line.is_error = result.is_error;
    open.line.duration_ms = Math.max(0, Math.round(ended));
  }

  return {
    async listToolCalls(
      actor: Caller,
      sessionId: SessionId,
      turnId: string,
    ): Promise<ListTurnToolCallsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const session = await reader.getSession(actor.ownerId, sessionId);
      if (session === null) throw NOT_FOUND();
      const runtimeKind = session.spec?.runtime.kind ?? null;
      const calls = new Map<string, OpenCall>();
      const items: ToolCallLine[] = [];
      let after: string | undefined;
      for (;;) {
        const page = await reader.readEvents(
          actor.ownerId,
          sessionId,
          {
            ...(after === undefined ? {} : { after }),
            limit: PAGE_ROWS,
            maxBytes: PAGE_BYTES,
            turnId,
          },
          async () => (await viewerFor(authorization, actor)).viewer,
        );
        if (page === null) throw NOT_FOUND();
        for (const frame of page.items) {
          if (frame.event === "assistant" || frame.event === "tool_use") {
            const line = lineOf(runtimeKind, frame, calls);
            if (line !== null) items.push(line);
          } else if (frame.event === "tool_result") {
            settle(frame, calls);
          }
        }
        const last = page.items.at(-1);
        if (!page.more || last === undefined) break;
        after = last.id;
      }
      return { session_id: sessionId, turn_id: turnId, items };
    },
  };
}

export type TurnToolCallService = ReturnType<typeof createTurnToolCallService>;
