import {
  isToolName,
  listedVersion,
  TOOL_PLATFORMS,
  type ToolName,
  type ToolPlatform,
  type ToolVersionAnswer,
  type ToolVersionList,
  toolFilePath,
  toolRegistryOf,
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
  const name = `${tool}@${version}`;
  const listed = list === null ? undefined : listedVersion(list, tool, version);
  const found = listed?.files[platform];
  const at = Date.parse(listed?.at ?? "");
  const until = at + days * DAY_MS;
  const waits = days > 0 && until > Date.now();
  if (read.file === null) {
    return Response.json(
      (list === null
        ? { because: "failed" }
        : listed === undefined
          ? { because: "no_such_version" }
          : found === undefined
            ? { because: "no_checksum" }
            : waits
              ? { because: "too_new", from: new Date(until).toISOString() }
              : found) satisfies ToolVersionAnswer,
    );
  }
  if (listed === undefined || found?.file !== read.file) {
    return refused("Werft's list of tool versions does not hold it", name);
  }
  return waits
    ? packageRefusal(tooNewError(tool, version, at, days), registry)
    : { file: toolFilePath(tool, listed, found) };
}
