import {
  isToolName,
  type ListedVersion,
  listedVersion,
  TOOL_PLATFORMS,
  type ToolName,
  type ToolPlatform,
  type ToolVersionAnswer,
  type ToolVersionList,
  toolFilePath,
  toolRegistryOf,
  versionsNamed,
} from "@werft-ai/system/tools";
import { packageUnchecked } from "../credential-told.ts";
import { packageRefusal, tooNewError } from "./package-age.ts";

const DAY_MS = 86_400_000;
const TOOL_ROUTE = /^tools-[a-z]+$/;
/** `/<tool>/<version>/<platform>`, and a file of it below that. */
const TOOL_PATH = /^\/([^/]+)\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/;

type ToolRead = {
  tool: ToolName;
  version: string;
  platform: ToolPlatform;
  file: string | null;
};

export const isToolRoute = (registry: string): boolean =>
  TOOL_ROUTE.test(registry);

function toolReadOf(registry: string, path: string): ToolRead | null {
  const [, tool = "", version = "", on, file = null] =
    TOOL_PATH.exec(path) ?? [];
  const platform = TOOL_PLATFORMS.find((one) => one === on);
  return isToolName(tool) &&
    toolRegistryOf(tool) === registry &&
    platform !== undefined
    ? {
        tool,
        version,
        platform,
        // The route let through only paths that decode.
        file: file && decodeURIComponent(file),
      }
    : null;
}

/**
 * One request of a tool route. What the list says of a version is answered
 * here; a file of it goes on to where the list and the tool's own line in
 * `TOOLS` put it, never to an address the request names.
 */
export function toolRequest(
  list: ToolVersionList | null,
  { registry, path, days }: { registry: string; path: string; days: number },
): Response | { file: string } {
  const read = toolReadOf(registry, path);
  const refused = (why: string, name?: string) =>
    packageRefusal(packageUnchecked(why, "fix_call", name), registry);
  if (read === null) return refused("the path names no tool of this route");
  const { tool, version, platform } = read;
  const waitsUntil = ({ at }: ListedVersion) =>
    days > 0 ? Date.parse(at) + days * DAY_MS : 0;
  if (read.file === null) {
    return Response.json(
      list === null
        ? { because: "failed" }
        : answerOf(list, { ...read, asked: version }, waitsUntil),
    );
  }
  const listed = list === null ? undefined : listedVersion(list, tool, version);
  const found = listed?.files[platform];
  if (listed === undefined || found?.file !== read.file) {
    return refused(
      "Werft's list of tool versions does not hold it",
      `${tool}@${version}`,
    );
  }
  return waitsUntil(listed) > Date.now()
    ? packageRefusal(
        tooNewError(tool, version, Date.parse(listed.at), days),
        registry,
      )
    : { file: toolFilePath(tool, listed, found) };
}

/** The newest of the versions asked for that can be had now, or why none can. */
function answerOf(
  list: ToolVersionList,
  { tool, asked, platform }: Omit<ToolRead, "version"> & { asked: string },
  waitsUntil: (listed: ListedVersion) => number,
): ToolVersionAnswer {
  const named = versionsNamed(Object.keys(list.tools[tool] ?? {}), asked);
  if (named.length === 0) return { because: "no_such_version" };
  const waits: number[] = [];
  let unvouched = false;
  for (const version of named) {
    const listed = listedVersion(list, tool, version);
    const file = listed?.files[platform];
    if (listed === undefined || file === undefined) {
      // One with a file for another platform only was not made for this one.
      unvouched ||= Object.keys(listed?.files ?? {}).length === 0;
      continue;
    }
    const until = waitsUntil(listed);
    if (until <= Date.now()) return { version, ...file };
    waits.push(until);
  }
  if (waits.length > 0) {
    return {
      because: "too_new",
      from: new Date(Math.min(...waits)).toISOString(),
    };
  }
  return { because: unvouched ? "no_checksum" : "no_such_version" };
}
