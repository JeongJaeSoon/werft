import { jsonResult, type WerftMcpTool } from "../extensions/index.ts";
import { resolvedTimeZone, zonedTimeText } from "../routines/index.ts";

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;

/** `value` with every instant in it as the zone's clock reads it. */
function onClock(value: unknown, zone: string): unknown {
  if (typeof value === "string") {
    return INSTANT.test(value) ? zonedTimeText(new Date(value), zone) : value;
  }
  if (Array.isArray(value)) return value.map((item) => onClock(item, zone));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, onClock(item, zone)]),
  );
}

/**
 * The tool with the times of its answer on the clock of whoever the call's
 * turn answers, as the agent repeats them in its own. Where that clock is not
 * known they stay in UTC, which the turn was told to say.
 */
export const onPersonsClock = <Call>(
  tool: WerftMcpTool<Call>,
  timeZoneOf: (call: Call) => Promise<string | null>,
): WerftMcpTool<Call> => ({
  ...tool,
  async call(args, call) {
    const result = await tool.call(args, call);
    if (result.structuredContent === undefined) return result;
    const zone = resolvedTimeZone((await timeZoneOf(call)) ?? "");
    return zone === null
      ? result
      : {
          ...result,
          ...jsonResult(
            onClock(result.structuredContent, zone) as Record<string, unknown>,
          ),
        };
  },
});
