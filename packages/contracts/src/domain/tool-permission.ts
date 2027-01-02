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

export const LAST_READ =
  "as last read. Nothing changes when it is another by now.";

type Some = Partial<Record<string, ToolPermission>>;

/** A save of some tools' values, each with the one its client last read. */
export const withPermissionsAsRead = <S extends z.ZodType<Some>>(
  permissionsSchema: S,
) =>
  z
    .object({
      permissions: permissionsSchema,
      expected_permissions: permissionsSchema.meta({
        description: `The \`permission\` of each tool named in \`permissions\`, ${LAST_READ}`,
      }),
    })
    .strict()
    .refine(
      (request) => {
        const { permissions, expected_permissions: expected } = request as {
          permissions: Some;
          expected_permissions: Some;
        };
        return (
          Object.keys(permissions).length > 0 &&
          Object.keys({ ...permissions, ...expected }).every(
            (name) =>
              Object.hasOwn(permissions, name) && Object.hasOwn(expected, name),
          )
        );
      },
      {
        path: ["expected_permissions"],
        message: "must name the tools `permissions` does, one at least",
      },
    );
