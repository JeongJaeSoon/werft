import { z } from "zod";

import { agentIdSchema } from "../shared/index.ts";

// User variables are retired: nothing registers one, no session takes one and
// no engine process is started with one. What is left here names what stored
// rows and saved cards still hold, until the tables and the column are dropped.

// The checks of the `env_variables` table.
export const ENV_VARIABLE_NAME_PATTERN = "^[A-Z][A-Z0-9_]{0,63}$";
export const ENV_VARIABLE_VALUE_MAX_BYTES = 48 * 1024;
export const ENV_VARIABLE_KIND_VALUES = ["plain", "secret"] as const;

/**
 * The names a card said it took, `capabilities.env`. Read and stored, since a
 * saved card's content hash covers it, but nothing acts on the names.
 */
export const cardEnvDeclarationSchema = z
  .array(
    z
      .object({
        // The shape only, so a card that names a reserved name still reads.
        name: z
          .string()
          .regex(
            new RegExp(ENV_VARIABLE_NAME_PATTERN),
            "must be an upper-case variable name",
          ),
      })
      .strict(),
  )
  .refine(
    (entries) => new Set(entries.map((e) => e.name)).size === entries.length,
    "env must not repeat a name",
  );

// The path parameters of the retired variable routes, which answer 410 until
// they are removed and are still documented.
const variableNameParam = z.string().min(1);
export const workspaceVariableParamsSchema = z.object({
  name: variableNameParam,
});
export const agentVariableParamsSchema = z.object({
  id: agentIdSchema,
  name: variableNameParam,
});

/** Why a session's variables were refused, on a stored `VARIABLE_REFUSED`. */
export const ENV_REFUSAL_VALUES = [
  "unresolved",
  "not_granted",
  "reserved_name",
  "too_large",
  "runtime_unsupported",
] as const;
export const envRefusalSchema = z.enum(ENV_REFUSAL_VALUES);
