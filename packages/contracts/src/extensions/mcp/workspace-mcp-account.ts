import { z } from "zod";
import { SERVICE_ACCOUNT_KEY_FILE_MAX } from "./google-drive-mcp.ts";

// What an MCP server's connection says of the account behind it, and how the
// server is drawn. No value of a credential is ever in a response.

/** The services drawn with a logo the console carries. */
export const MCP_BRANDS = ["github", "slack", "google_drive"] as const;
export type McpBrand = (typeof MCP_BRANDS)[number];

const BRAND_HOSTS: Readonly<Record<string, McpBrand>> = {
  "api.githubcopilot.com": "github",
  "mcp.slack.com": "slack",
  "drivemcp.googleapis.com": "google_drive",
};

/**
 * The service a server's address is of, by its exact host over https. Never
 * by its name, which whoever registers it picks.
 */
export function mcpBrandOf(url: string): McpBrand | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (parsed?.protocol !== "https:") return null;
  return Object.hasOwn(BRAND_HOSTS, parsed.host)
    ? (BRAND_HOSTS[parsed.host] ?? null)
    : null;
}

export const mcpServerIconSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("brand"), brand: z.enum(MCP_BRANDS) }).strict(),
    z
      .object({
        kind: z.literal("own"),
        /** Goes in the icon's address, so a changed icon is another address. */
        version: z.string().min(1),
      })
      .strict(),
  ])
  .meta({
    description:
      "What the server is drawn with: a service's logo, told by its address, or the icon the server names for itself, read from `/v1/workspace/mcp-servers/{id}/icon`. Absent where there is neither, and from a release before it.",
  });
export type McpServerIcon = z.infer<typeof mcpServerIconSchema>;

export const mcpServerIconQuerySchema = z
  .object({
    v: z.string().max(64).optional().meta({
      description:
        "The icon's `version`. It only keeps a browser from showing an older icon; the answer is always the current one.",
    }),
  })
  .strict();

export const mcpConnectionAccountSchema = z
  .object({
    email: z.string().min(1),
    /** Connected with a service account's key, by no person's sign-in. */
    service_account: z.boolean(),
  })
  .strict()
  .meta({
    description:
      "The account the server knows the connection by. Absent where the server does not say, for a caller who does not manage the account, and from a release before it.",
  });
export type McpConnectionAccount = z.infer<typeof mcpConnectionAccountSchema>;

export const putMcpServiceAccountRequestSchema = z
  .object({
    key: z.string().min(1).max(SERVICE_ACCOUNT_KEY_FILE_MAX).meta({
      description:
        "The whole text of the service account's JSON key file. Its account and private key are kept, the key as a secret that is never sent back.",
    }),
  })
  .strict();
export type PutMcpServiceAccountRequest = z.infer<
  typeof putMcpServiceAccountRequestSchema
>;

/** The folders the connected account sees; none is no failure. */
export const mcpAccountFoldersSchema = z
  .object({
    /** By their names. */
    folders: z.array(z.string()),
    /** There are more than the ones named. */
    more: z.boolean(),
  })
  .strict();
export type McpAccountFolders = z.infer<typeof mcpAccountFoldersSchema>;

/** What calls the server with the connection now, counted. */
export const mcpConnectionImpactSchema = z
  .object({
    agents: z.number().int().nonnegative(),
    channels: z.number().int().nonnegative(),
    routines: z.number().int().nonnegative(),
  })
  .strict();
export type McpConnectionImpact = z.infer<typeof mcpConnectionImpactSchema>;
