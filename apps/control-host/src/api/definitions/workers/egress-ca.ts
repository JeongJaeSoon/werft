import {
  egressCaStatusSchema,
  rotateEgressCaRequestSchema,
  rotateEgressCaResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EGRESS_DESTINATION_MANAGERS, EXAMPLE_RECEIPT_ID } from "../shared.ts";

const EGRESS_CA_KEY_NOTE =
  "Only public certificates are ever answered: no response, receipt or log line holds a private key.";

const EXAMPLE_EGRESS_CA_STATUS = {
  items: [
    {
      id: "5a0c9e17-2b6d-4c3f-8e41-7d9a0b1c2e3f",
      state: "current",
      fingerprint: "9f2c".repeat(16),
      certificate:
        "-----BEGIN CERTIFICATE-----\nMIIB6TCCAZCgAwIBAgIQ...\n-----END CERTIFICATE-----\n",
      created_at: "2026-12-14T01:00:00.000Z",
      expires_at: "2028-12-13T01:00:00.000Z",
      trusted_until: null,
    },
  ],
  waiting: false,
};

export const egressCaApi = defineApi({
  getEgressCa: {
    method: "get",
    path: "/v1/workspace/egress-ca",
    tag: "Workspace settings",
    summary: "Network access: the certificate authority of inspected HTTPS",
    description: `${EGRESS_DESTINATION_MANAGERS} The installation's certificate authority for inspected HTTPS: one for the whole installation, whichever workspace asks. \`items\` lists the \`current\` authority (the one that signs), then \`next\` (made by a staged rotation, signing nothing yet), then each \`retired\` one, which signs nothing and whose certificate stays among those new sessions trust until \`trusted_until\`, 24 hours after it was retired. \`items\` is empty until the first authority is made, which happens when one is first needed and never on this read. A staged rotation that has become due takes over at this read, as it does whenever a certificate is asked for; \`waiting\` is true while \`next\` is still held back by a run that started before it was made. ${EGRESS_CA_KEY_NOTE}`,
    auth: "session",
    success: {
      status: 200,
      schema: egressCaStatusSchema,
      description: "The authorities and whether a rotation is waiting.",
      example: EXAMPLE_EGRESS_CA_STATUS,
    },
    errors: [401, 403, 503],
  },
  rotateEgressCa: {
    method: "post",
    path: "/v1/workspace/egress-ca/rotate",
    tag: "Workspace settings",
    summary: "Network access: rotate the certificate authority",
    description: `${EGRESS_DESTINATION_MANAGERS} \`mode\` \`staged\` makes a \`next\` authority. Sessions started from then on trust both; \`next\` takes over signing once no run that started before it is still open, and the old authority's private key is deleted in the same step. While such a run stays open the rotation waits (\`waiting\`), with no time limit; a second \`staged\` call then is 409 \`rotation_pending\`. \`mode\` \`now\` puts a new authority in place at once (\`next\`, when one is waiting): the old key is deleted, and sessions already running, which do not trust the new authority, get certificate errors on inspected addresses until they are started again. Either way the old authority's public certificate stays trusted by new sessions for 24 hours, as long as a certificate it signed can live. With no authority yet, either mode makes the first. ${EGRESS_CA_KEY_NOTE} Writes a \`rotate_egress_ca\` receipt (\`create_egress_ca\` for the first) holding the ids and fingerprints of the authorities it touched and nothing else.`,
    auth: "session",
    body: rotateEgressCaRequestSchema,
    requestExample: { mode: "staged" },
    success: {
      status: 200,
      schema: rotateEgressCaResponseSchema,
      description: "The authorities as they are now, and the receipt.",
      example: { ...EXAMPLE_EGRESS_CA_STATUS, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`reason_code` `rotation_pending`: a staged rotation is already waiting to take over; send `mode` `now` to put it in place at once.",
    },
    idempotent: false,
  },
});
