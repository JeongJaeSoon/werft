import {
  eventToolCall,
  eventToolResult,
  MCP_TOOL_PREFIX,
  PLATFORM_SYSTEM_SUBTYPE_VALUES,
  type SessionEventPayload,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import {
  OWN_ACCOUNT_SERVERS_LISTED,
  OWN_ACCOUNT_TOOL,
} from "@werft-ai/platform";
import { startFailureEventShown } from "./start-failures.ts";

/** What a withheld turn's `error` event says in place of its own words. */
export const WITHHELD_ERROR_MESSAGE =
  "Withheld: this turn's Slack message was deleted";

const platformSubtypes: ReadonlySet<unknown> = new Set(
  PLATFORM_SYSTEM_SUBTYPE_VALUES,
);

/**
 * An event of a turn whose instruction Slack deleted, as a reader is
 * served it: what tells the turn's course is kept (kinds, tool call ids
 * and names, a result's usage and outcome), every word it read or wrote is
 * left out, an engine's free-form notes and reasons included. The
 * platform's own system events (but auto mode's reason for a refusal) and
 * status events (but a title) pass.
 */
export function withheldEventPayload(
  payload: SessionEventPayload,
): SessionEventPayload {
  switch (payload.event) {
    case "assistant":
    case "tool_use": {
      const call = eventToolCall(payload.data);
      return {
        event: payload.event,
        data: {
          type: "assistant",
          ...(payload.data.parent_tool_use_id === undefined
            ? {}
            : { parent_tool_use_id: payload.data.parent_tool_use_id }),
          ...(call === null
            ? {}
            : { tool_call: { id: call.id, name: call.name, input: {} } }),
        },
      };
    }
    case "tool_result": {
      const result = eventToolResult(payload.data);
      return {
        event: "tool_result",
        data:
          result === null
            ? {}
            : {
                tool_result: {
                  tool_call_id: result.tool_call_id,
                  is_error: result.is_error,
                  text: "",
                  ...(result.not_run === true ? { not_run: true } : {}),
                },
              },
      };
    }
    case "question":
      return { event: "question", data: { ...payload.data, input: {} } };
    case "system":
      if (payload.data.subtype === "unattended_refusal") {
        const { reason: _reason, ...data } = payload.data;
        return { event: "system", data };
      }
      return platformSubtypes.has(payload.data.subtype)
        ? payload
        : {
            event: "system",
            data: {
              type: "system",
              ...(payload.data.engine_event === undefined
                ? {}
                : { engine_event: payload.data.engine_event }),
            },
          };
    case "error":
      return {
        event: "error",
        data: {
          message: WITHHELD_ERROR_MESSAGE,
          ...(payload.data.code === undefined
            ? {}
            : { code: payload.data.code }),
        },
      };
    case "status": {
      if (payload.data.title === undefined) return payload;
      const { title: _title, ...data } = payload.data;
      return { event: "status", data };
    }
    case "result": {
      const { type, subtype, session_id, usage, runtime } = payload.data;
      const turn =
        payload.data.turn === undefined
          ? undefined
          : { ...payload.data.turn, terminal_reason: null };
      return {
        event: "result",
        data: Object.fromEntries(
          Object.entries({
            type,
            subtype,
            session_id,
            usage,
            turn,
            runtime,
          }).filter(([, value]) => value !== undefined),
        ) as typeof payload.data,
      };
    }
    default:
      return payload;
  }
}

/**
 * Whether it is a call or a result of the tool that may name the server whose
 * account the work needs: that stays between Werft and the person who asked.
 */
const namesOwnAccountServer = ({ data }: SessionEventPayload): boolean =>
  eventToolCall(data)?.name ===
    `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${OWN_ACCOUNT_TOOL}` ||
  eventToolResult(data)?.text.startsWith(OWN_ACCOUNT_SERVERS_LISTED) === true;

/** An event as any reader is served it. */
export function eventShown(
  payload: SessionEventPayload,
  { withheld, titleDeleted }: { withheld: boolean; titleDeleted: boolean },
): SessionEventPayload {
  const told = settingsChangeShown(startFailureEventShown(payload));
  if (withheld || namesOwnAccountServer(told)) {
    return withheldEventPayload(told);
  }
  return titleDeleted ? withoutTitle(told) : told;
}

/** A change of the agent's settings under the name readers know it by. */
function settingsChangeShown(
  payload: SessionEventPayload,
): SessionEventPayload {
  return payload.event === "system" &&
    payload.data.subtype === "agent_release_changed"
    ? {
        event: "system",
        data: { ...payload.data, subtype: "agent_settings_changed" },
      }
    : payload;
}

/** A status event without the title a withheld one would show. */
function withoutTitle(payload: SessionEventPayload): SessionEventPayload {
  if (payload.event !== "status" || payload.data.title === undefined) {
    return payload;
  }
  const { title: _title, ...data } = payload.data;
  return { event: "status", data };
}
