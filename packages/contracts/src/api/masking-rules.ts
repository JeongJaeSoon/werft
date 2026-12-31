import { z } from "zod";
import {
  personSchema,
  revisionSchema,
  timestampSchema,
} from "../shared/index.ts";
import { isStorableIdentifier } from "./workspace-mcp.ts";

// Masking rules: what a workspace has masked beside what Werft always masks.
// They come from the company's `werft` repository and from the settings
// screen. A rule tells what a company's own numbers and keys look like, so
// only who may change the rules reads them.

/** A type brand, not a zod one: a schema brand stays in every bundle. */
export type MaskingRuleId = string & { readonly __brand: "MaskingRuleId" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const parseMaskingRuleId = (value: string): MaskingRuleId | null =>
  UUID.test(value) ? (value.toLowerCase() as MaskingRuleId) : null;

/** Where a company keeps its rules: this file of its repository of this name. */
export const MASKING_REPOSITORY_NAME = "werft";
export const MASKING_RULE_FILE_PATH = ".werft/masking.toml";

const storable = { message: "must hold no control character" };

/** One name is one rule, whichever way its accents are encoded. */
export const maskingRuleNameSchema = z
  .string()
  .transform((name) => name.normalize("NFC").trim())
  .pipe(z.string().min(1).max(100).refine(isStorableIdentifier, storable));

const patternSchema = z.string().min(1).refine(isStorableIdentifier, storable);

export const maskingRuleInputSchema = z.strictObject({
  /** Stands where a value was masked, for everyone who reads the text. */
  name: maskingRuleNameSchema,
  regex: patternSchema,
  /**
   * True: the value is a key, so a push, an uploaded file and a skill that
   * holds it are refused. False: it is masked only where people read.
   */
  blocks_push: z.boolean(),
});
export type MaskingRuleInput = z.infer<typeof maskingRuleInputSchema>;

/** A rule as a settings file carries it. */
export const maskingRuleFileSchema = z.strictObject({
  regex: patternSchema,
  blocks_push: z.boolean(),
});
export type MaskingRuleFile = z.infer<typeof maskingRuleFileSchema>;

export const maskingRepositoryRuleSchema = z.strictObject({
  name: z.string(),
  regex: z.string(),
  blocks_push: z.boolean(),
});
export type MaskingRepositoryRule = z.infer<typeof maskingRepositoryRuleSchema>;

export const maskingRuleSchema = z.strictObject({
  id: z.uuid(),
  ...maskingRepositoryRuleSchema.shape,
  /** Moves with every change: the `If-Match` of the next one. */
  revision: revisionSchema,
  /** The company repository has a rule of this name, which is used instead. */
  overridden: z.boolean(),
  updated_by: personSchema.nullable(),
  updated_at: timestampSchema,
});
export type MaskingRule = z.infer<typeof maskingRuleSchema>;

export const maskingRuleFileIssueSchema = z.strictObject({
  /** Counted from 1; null for the file as a whole. */
  line: z.number().int().positive().nullable(),
  message: z.string(),
});
export type MaskingRuleFileIssue = z.infer<typeof maskingRuleFileIssueSchema>;

export const MASKING_FILE_STATE_VALUES = [
  /** The file at the default branch's tip is in use. */
  "ok",
  /** That file cannot be used, for `issues`. */
  "invalid",
  /** The repository has no such file. */
  "absent",
  /**
   * GitHub said that the repository is not there or that the App may not see
   * it: what is in use was read before. GitHub not answering is not this.
   */
  "unreachable",
] as const;
export type MaskingFileState = (typeof MASKING_FILE_STATE_VALUES)[number];

export const maskingRepositorySchema = z.strictObject({
  /** `owner/werft`. */
  full_name: z.string(),
  branch: z.string(),
  state: z.enum(MASKING_FILE_STATE_VALUES),
  /** The commit whose file is in use; null while none is. */
  commit: z.string().nullable(),
  applied_at: timestampSchema.nullable(),
  checked_at: timestampSchema,
  issues: z.array(maskingRuleFileIssueSchema),
  /** The rules in use, in the file's order. */
  rules: z.array(maskingRepositoryRuleSchema),
});
export type MaskingRepository = z.infer<typeof maskingRepositorySchema>;

export const maskingRuleListSchema = z.strictObject({
  /** Moves with every change of either source. */
  revision: revisionSchema,
  /** Null while no company repository was found. */
  repository: maskingRepositorySchema.nullable(),
  /** The rules added on the screen, by name. */
  items: z.array(maskingRuleSchema),
});
export type MaskingRuleList = z.infer<typeof maskingRuleListSchema>;

export const previewMaskingRuleRequestSchema = z.strictObject({
  regex: patternSchema,
  blocks_push: z.boolean(),
  /** A value the rule is meant to mask. Tried, never stored. */
  example: z.string().min(1).optional(),
});
export type PreviewMaskingRuleRequest = z.infer<
  typeof previewMaskingRuleRequestSchema
>;

/**
 * What a rule not saved yet would mask of the last seven days: the answers and
 * progress notes of the sessions the caller may see, as stored, so with what
 * was masked then still masked.
 */
export const maskingRulePreviewSchema = z.strictObject({
  /** Whether the rule masks the whole example; null when none was sent. */
  covers_example: z.boolean().nullable(),
  /** The texts looked at, newest first. */
  texts: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
  /** More of the texts match than a rule for one kind of value would. */
  too_wide: z.boolean(),
  /** Every text since then was looked at. */
  since: timestampSchema,
  /** False when there was no time to look at all seven days. */
  complete: z.boolean(),
  /** The newest texts that match, cut around the first place that does. */
  hits: z.array(
    z.strictObject({
      parts: z.array(
        z.strictObject({
          text: z.string(),
          /** Of a rule that blocks a push, only how the value begins. */
          masked: z.boolean(),
        }),
      ),
    }),
  ),
});
export type MaskingRulePreview = z.infer<typeof maskingRulePreviewSchema>;

export const maskingRuleParamsSchema = z.strictObject({ id: z.uuid() });

export const maskingRuleResponseSchema = z.strictObject({
  rule: maskingRuleSchema,
  /** Null when nothing changed. */
  receipt_id: z.uuid().nullable(),
});
export type MaskingRuleResponse = z.infer<typeof maskingRuleResponseSchema>;

export const deleteMaskingRuleResponseSchema = z.strictObject({
  id: z.uuid(),
  deleted: z.literal(true),
  receipt_id: z.uuid(),
});
export type DeleteMaskingRuleResponse = z.infer<
  typeof deleteMaskingRuleResponseSchema
>;

export const deleteMaskingRuleFileResponseSchema = z.strictObject({
  /** The rules no longer used, by name. */
  names: z.array(z.string()),
  receipt_id: z.uuid(),
});
export type DeleteMaskingRuleFileResponse = z.infer<
  typeof deleteMaskingRuleFileResponseSchema
>;
