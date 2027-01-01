import { z } from "zod";
import {
  type ToolPermission,
  toolPermissionSchema,
  withPermissionsAsRead,
} from "../domain/tool-permission.ts";

/**
 * The engine's own tools an agent's settings give a value, by what they do.
 * `Read` and the tools without a place outside the turn have none.
 */
export const BUILTIN_TOOL_GROUPS = {
  shell: ["Bash"],
  file_edit: ["Edit", "Write", "NotebookEdit"],
  web: ["WebFetch", "WebSearch"],
} as const satisfies Record<string, readonly string[]>;

export const builtinToolPermissionsSchema = z
  .object({
    shell: toolPermissionSchema,
    file_edit: toolPermissionSchema,
    web: toolPermissionSchema,
  })
  .strict();
export type BuiltinToolPermissions = z.infer<
  typeof builtinToolPermissionsSchema
>;
export type BuiltinToolGroup = keyof BuiltinToolPermissions;

const someSchema = builtinToolPermissionsSchema.partial();

/**
 * An agent's values from what it keeps, a group it keeps none of allowed.
 * What does not read allows nothing: only a strict write stores one.
 */
export function builtinToolPermissionsOf(
  stored: unknown,
): BuiltinToolPermissions {
  const kept = someSchema.safeParse(stored ?? {});
  const unset: ToolPermission = kept.success ? "allow" : "block";
  const { shell = unset, file_edit = unset, web = unset } = kept.data ?? {};
  return { shell, file_edit, web };
}

/** The engine's tools of the groups that have `value`. */
export const builtinToolsThat = (
  value: ToolPermission,
  permissions: BuiltinToolPermissions,
): string[] =>
  Object.entries(BUILTIN_TOOL_GROUPS).flatMap(([group, tools]) =>
    permissions[group as BuiltinToolGroup] === value ? tools : [],
  );

/** What the named groups are to be from now on; the others stay as they are. */
export const putBuiltinToolPermissionsRequestSchema =
  withPermissionsAsRead(someSchema);
export type PutBuiltinToolPermissionsRequest = z.infer<
  typeof putBuiltinToolPermissionsRequestSchema
>;

export const agentBuiltinToolsSchema = z
  .object({ permissions: builtinToolPermissionsSchema })
  .strict();
export type AgentBuiltinTools = z.infer<typeof agentBuiltinToolsSchema>;
