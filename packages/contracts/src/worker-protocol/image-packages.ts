import { z } from "zod";
import { sha256HexSchema } from "../shared/index.ts";
import { workerScopeSchema } from "./worker-scope.ts";

/** Where the worker image writes its package list (apps/worker/Dockerfile). */
export const IMAGE_PACKAGES_FILE = "/app/IMAGE_PACKAGES.json";

// Room for a derived image several times the shipped one's list, while the
// upload stays under the request body limit once its quotes are escaped.
export const IMAGE_PACKAGES_TEXT_MAX_BYTES = 40 * 1024;

const nameSchema = z.string().min(1).max(256);

/** The sha256 of the list file's bytes, as the image wrote them. */
export const imagePackagesDigestSchema =
  sha256HexSchema.brand<"ImagePackagesDigest">();
export type ImagePackagesDigest = z.infer<typeof imagePackagesDigestSchema>;

/** The list file: what the image can run, by name and version. */
export const imagePackagesSchema = z
  .object({
    python: z.record(nameSchema, nameSchema),
    system: z.record(nameSchema, nameSchema),
    commands: z.array(nameSchema),
    /**
     * The top-level names `import` finds in the image's Python, standard
     * library included. `python` names distributions, which import under
     * other names (python-docx as docx). Absent in a list from an older image.
     */
    python_modules: z.array(nameSchema).optional(),
  })
  .strict();
export type ImagePackages = z.infer<typeof imagePackagesSchema>;

// Sent with the claim when the image holds a readable list. The claim answers
// `image_packages_wanted` when the server has no list under that digest; an
// older worker drops the answer's key.
export const imagePackagesClaimSchema = z
  .object({ digest: imagePackagesDigestSchema })
  .strict();

// The list file as the image holds it, sent once the server asked for it.
// The server keeps it only when it hashes to the digest this attempt's claim
// announced, and never replaces a list it already holds under that digest.
export const imagePackagesRequestSchema = workerScopeSchema
  .extend({
    digest: imagePackagesDigestSchema,
    text: z
      .string()
      .min(1)
      .refine(
        (text) =>
          new TextEncoder().encode(text).byteLength <=
          IMAGE_PACKAGES_TEXT_MAX_BYTES,
        {
          message: `the list is at most ${IMAGE_PACKAGES_TEXT_MAX_BYTES} bytes`,
        },
      ),
  })
  .strict();
export type ImagePackagesRequest = z.infer<typeof imagePackagesRequestSchema>;

// `stored` is false when a list under the digest was already kept.
export const imagePackagesResponseSchema = z
  .object({ stored: z.boolean() })
  .strict();
export type ImagePackagesResponse = z.infer<typeof imagePackagesResponseSchema>;

export const imagePackagesRoute = {
  request: imagePackagesRequestSchema,
  response: imagePackagesResponseSchema,
} as const;
