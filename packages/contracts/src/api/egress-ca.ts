import { z } from "zod";
import { receiptIdSchema, timestampSchema } from "../shared/index.ts";

// The installation's certificate authority for the HTTPS the egress proxy
// opens: its public certificates and where a rotation stands. Nothing here
// holds a private key.

export const egressCaSchema = z
  .object({
    id: z.uuid(),
    /**
     * `current` signs; `next` was made to take over and signs nothing yet;
     * `retired` signs nothing and stays trusted until `trusted_until`.
     */
    state: z.enum(["current", "next", "retired"]),
    /** SHA-256 of the certificate's DER, lower case hex. */
    fingerprint: z.string(),
    /** The public certificate, PEM. */
    certificate: z.string(),
    created_at: timestampSchema,
    expires_at: timestampSchema,
    /** Null unless `retired`. */
    trusted_until: timestampSchema.nullable(),
  })
  .strict();
export type EgressCa = z.infer<typeof egressCaSchema>;

export const egressCaStatusSchema = z
  .object({
    /** `current`, then `next`, then the retired; empty until the first is made. */
    items: z.array(egressCaSchema),
    /** `next` waits on an open run whose claim did not hand it. */
    waiting: z.boolean(),
  })
  .strict();
export type EgressCaStatus = z.infer<typeof egressCaStatusSchema>;

export const rotateEgressCaRequestSchema = z
  .object({
    /**
     * `staged`: make `next`, which takes over once no open run was handed
     * the authorities without it. `now`: a new authority signs from this call
     * on, and sessions
     * already running do not trust it.
     */
    mode: z.enum(["staged", "now"]),
  })
  .strict();
export type RotateEgressCaRequest = z.infer<typeof rotateEgressCaRequestSchema>;

export const rotateEgressCaResponseSchema = egressCaStatusSchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();
export type RotateEgressCaResponse = z.infer<
  typeof rotateEgressCaResponseSchema
>;
