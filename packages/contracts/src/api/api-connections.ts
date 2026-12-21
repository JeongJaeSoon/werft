import { z } from "zod";
import { secretValueSchema } from "../access-control/slack-secrets.ts";
import { ENV_VARIABLE_NAME_PATTERN } from "../agents/env-variables.ts";
import { egressEntryMethodsSchema } from "./egress-destinations.ts";
import { isStorableIdentifier } from "./workspace-mcp.ts";

const subjectKind = z.enum(["workspace", "agent"]);
const fieldNo = z.number().int().min(1).max(2_147_483_647);
// A field is one credential value the connection sends. The agent only sees a
// stand-in, named by env_name and shaped by fake_prefix and fake_length.
const fieldShape = {
  field_no: fieldNo,
  env_name: z.string().regex(new RegExp(ENV_VARIABLE_NAME_PATTERN)),
  fake_prefix: z
    .string()
    .regex(/^[!-~]*$/)
    .max(4082)
    .optional(),
  fake_length: z.number().int().min(14).max(4096).nullable().optional(),
};

const fieldSchema = z.discriminatedUnion("placement", [
  z.strictObject({ ...fieldShape, placement: z.literal("bearer") }),
  z.strictObject({
    ...fieldShape,
    placement: z.literal("header"),
    param_name: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  }),
]);

export const createApiConnectionRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).refine(isStorableIdentifier),
  hosts: z
    .array(
      z.strictObject({
        host: z
          .string()
          .min(1)
          .max(253)
          .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/),
        port: z.number().int().min(1).max(65535).optional(),
      }),
    )
    .min(1),
  fields: z.array(fieldSchema).min(1),
  subject_kinds: z.array(subjectKind).optional(),
  methods: egressEntryMethodsSchema.optional(),
  path_patterns: z.array(z.string().min(1)).optional(),
});
export type CreateApiConnectionRequest = z.infer<
  typeof createApiConnectionRequestSchema
>;

export const apiConnectionParamsSchema = z.strictObject({ id: z.uuid() });
export const agentApiConnectionParamsSchema = apiConnectionParamsSchema.extend({
  agent_id: z.uuid(),
});

export const createApiConnectionResponseSchema = z.strictObject({
  id: z.uuid(),
});

export const putApiConnectionKeyRequestSchema = z.strictObject({
  subject: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("workspace") }),
    z.strictObject({ kind: z.literal("agent"), agent_id: z.uuid() }),
  ]),
  fields: z
    .array(z.strictObject({ field_no: fieldNo, value: secretValueSchema }))
    .min(1),
});
export type PutApiConnectionKeyRequest = z.infer<
  typeof putApiConnectionKeyRequestSchema
>;

export const putApiConnectionKeyResponseSchema = z.strictObject({
  version: z.number().int().positive(),
  fields: z.array(
    z.strictObject({ field_no: fieldNo, last4: z.string().length(4) }),
  ),
});
export type PutApiConnectionKeyResponse = z.infer<
  typeof putApiConnectionKeyResponseSchema
>;

export const setAgentApiConnectionRequestSchema = z.strictObject({
  enabled: z.boolean(),
});
