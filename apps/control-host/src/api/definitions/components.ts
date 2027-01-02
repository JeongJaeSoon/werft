import {
  apiErrorResponseSchema,
  installationLimitsResponseSchema,
  memberLimitsResponseSchema,
  receiptListItemSchema,
  requestBodyInvalidDetailsSchema,
  sessionDurabilitySchema,
  sessionRepositorySchema,
  sessionSummarySchema,
  settingsDocumentSchema,
  slackSecretSummarySchema,
  teamDetailSchema,
  teamPublicDetailSchema,
  turnSummarySchema,
} from "@werft-ai/contracts";
import { named } from "./define.ts";

export const NESTED_COMPONENTS = [
  apiErrorResponseSchema,
  sessionSummarySchema,
  sessionRepositorySchema,
  sessionDurabilitySchema,
  turnSummarySchema,
  named("Receipt", receiptListItemSchema),
  slackSecretSummarySchema,
  installationLimitsResponseSchema,
  memberLimitsResponseSchema,
  settingsDocumentSchema,
  requestBodyInvalidDetailsSchema,
  teamDetailSchema,
  teamPublicDetailSchema,
] as const;
