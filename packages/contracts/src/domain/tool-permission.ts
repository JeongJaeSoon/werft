import { z } from "zod";

/**
 * The one value a tool has for an agent, from the least strict. `allow`: it
 * may be called, as the permission mode goes. `ask`: a person allows each call
 * on its own. `block`: no agent sees it.
 */
export const TOOL_PERMISSIONS = ["allow", "ask", "block"] as const;
export const toolPermissionSchema = z.enum(TOOL_PERMISSIONS);
export type ToolPermission = z.infer<typeof toolPermissionSchema>;

export const stricterPermission = (
  ...values: readonly ToolPermission[]
): ToolPermission =>
  TOOL_PERMISSIONS.filter((one) => values.includes(one)).at(-1) ?? "allow";
