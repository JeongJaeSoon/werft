import { z } from "zod";
import { timestampSchema } from "../shared/index.ts";
import {
  imagePackagesDigestSchema,
  imagePackagesSchema,
} from "../worker-protocol/image-packages.ts";

// The package lists this installation's worker images announced: one per
// list digest, for the whole installation, whichever workspace reads them.

export const imagePackageListItemSchema = z
  .object({
    digest: imagePackagesDigestSchema,
    /** When the server first kept this list. */
    reported_at: timestampSchema,
    packages: imagePackagesSchema,
  })
  .strict();
export type ImagePackageListItem = z.infer<typeof imagePackageListItemSchema>;

export const imagePackageListSchema = z
  .object({
    /** Newest first; empty until a worker hands a list in. */
    items: z.array(imagePackageListItemSchema),
  })
  .strict();
export type ImagePackageList = z.infer<typeof imagePackageListSchema>;
