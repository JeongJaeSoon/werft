import { z } from "zod";
import { mcpServerIdSchema } from "../agents/card.ts";
import { sha256HexSchema } from "../shared/index.ts";

/**
 * What an MCP server asked a person before it runs a tool call: one choice
 * among its own options, carried back to it as it was made.
 */
export const mcpConfirmOptionSchema = z
  .object({
    value: z.string().min(1).max(200),
    label: z.string().min(1).max(200),
  })
  .strict();

/** Before a path, where a tool's argument takes a workspace file's content. */
export const WORKSPACE_FILE = "workspace-file:";

export const MCP_CONFIRM_MESSAGE_MAX_LENGTH = 4000;
export const MCP_CONFIRM_OPTIONS_MAX = 10;

/** As a worker registers it, on the permission request of the call. */
export const mcpConfirmRequestSchema = z
  .object({
    server: mcpServerIdSchema,
    message: z.string().min(1).max(MCP_CONFIRM_MESSAGE_MAX_LENGTH),
    options: z
      .array(mcpConfirmOptionSchema)
      .min(1)
      .max(MCP_CONFIRM_OPTIONS_MAX)
      .refine(
        (options) =>
          new Set(options.map(({ value }) => value)).size === options.length,
        "Option values must be unique",
      ),
    /** Where in the call the answer goes: the server's key and form field. */
    key: z.string().min(1).max(200),
    field: z.string().min(1).max(200),
    /** Of the state the server wants back with the answer. */
    state_sha256: sha256HexSchema.nullable(),
    /**
     * Arguments the input shows as a file's path and the call carries as its
     * content: where each is, by JSON pointer, and the digest of what is sent.
     */
    contents: z
      .array(
        z
          .object({ at: z.string().min(1).max(1000), sha256: sha256HexSchema })
          .strict(),
      )
      .max(20),
  })
  .strict();

export const MCP_CHOICE_KINDS = ["once", "lasting", "refusal"] as const;

const GOOGLE_CHOICE_FIELD = "approval_choice";

/** `google`: the server is registered at one of Google's addresses. */
type McpAsker = { google: boolean; field: string };

const hasGoogleChoices = ({ google, field }: McpAsker) =>
  google && field === GOOGLE_CHOICE_FIELD;

/** How long the server keeps a choice that lasts, where that is known. */
export const mcpChoiceDays = (asker: McpAsker): number | undefined =>
  hasGoogleChoices(asker) ? 90 : undefined;

/**
 * What an option of the server's does. Google's are known by their value.
 * Every other option is taken for one that lasts: what a server writes on it
 * does not settle what it does.
 */
export function mcpChoiceKind(
  asker: McpAsker,
  { value }: { value: string },
): (typeof MCP_CHOICE_KINDS)[number] {
  if (!hasGoogleChoices(asker)) return "lasting";
  if (value === "ALLOW_ONCE") return "once";
  return /^DENY(?:_|$)/.test(value) ? "refusal" : "lasting";
}

/** As the API lists it. */
export const mcpConfirmViewSchema = z.object({
  server: mcpServerIdSchema,
  message: z.string().min(1).meta({
    description:
      "The MCP server's own words about the call, as the worker passed them on: untrusted text.",
  }),
  options: z
    .array(
      z.object({
        value: z.string().min(1),
        label: z.string().min(1),
        kind: z.enum(MCP_CHOICE_KINDS),
      }),
    )
    .meta({
      description:
        "The server's options, in its order. An `allow` names one as `choice`. `lasting` ones go on past this call, on the server's side, for everyone who uses the account; every option of a server that is not Google's counts as one. A `refusal` is given as `deny`, with no choice.",
    }),
  account: z.object({ owner: z.enum(["workspace", "agent", "user"]) }).meta({
    description:
      "Whose account the call goes out on, so whom a `lasting` choice reaches: every agent of the workspace, the agent, or one person.",
  }),
  lasting_days: z.number().int().positive().optional().meta({
    description:
      "How many days the server keeps a `lasting` choice, by its own rule. Only for Google's servers, the ones it is known of.",
  }),
  lasting_answerable: z.boolean().optional().meta({
    description:
      "Whether this caller may give a `lasting` choice: a workspace owner for the workspace's account, a manager of the agent for the agent's, and only that person for a person's own. A hint; the answer is judged again (403, `error.details.reason_code` `lasting_choice`).",
  }),
});

export type McpConfirmRequest = z.infer<typeof mcpConfirmRequestSchema>;
export type McpConfirmView = z.infer<typeof mcpConfirmViewSchema>;
export type McpChoiceKind = (typeof MCP_CHOICE_KINDS)[number];
