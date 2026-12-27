import type { PermissionGrant, WorkerCapabilities } from "@werft-ai/contracts";

// An allow for a call auto mode refused is spent only by a worker that makes
// the engine ask for that call again: any other would read it as an answer to
// an ask of its own.
function parksRefused(capabilities: WorkerCapabilities | undefined): boolean {
  return (
    capabilities?.classifier_approval === true &&
    capabilities.classifier_park === true
  );
}

/**
 * What the claim's runtime config says of approvals. An older worker refuses
 * each field: without the first a call auto mode refused stays refused,
 * without the second a turn that waits on such a call never parks, without
 * the third it reports no rules for a call a session allow covered, and
 * without the fourth it does not say which calls auto mode blocked.
 */
export function approvalConfigOf(
  capabilities: WorkerCapabilities | undefined,
): {
  classifier_approval?: true;
  classifier_park?: true;
  session_allow_rules?: true;
  classifier_blocked?: true;
} {
  return {
    ...(capabilities?.classifier_blocked === true
      ? { classifier_blocked: true }
      : {}),
    ...(capabilities?.session_allow_rules === true
      ? { session_allow_rules: true }
      : {}),
    ...(capabilities?.classifier_approval === true
      ? { classifier_approval: true }
      : {}),
    ...(parksRefused(capabilities) ? { classifier_park: true } : {}),
  };
}

/** The grants of a claim, as the worker that makes it can parse and spend them. */
export function claimGrantsOf(
  held: readonly PermissionGrant[] = [],
  capabilities: WorkerCapabilities | undefined,
): { grants?: PermissionGrant[] } {
  const grants = held
    .filter(
      (grant) =>
        (grant.refused_call !== true || parksRefused(capabilities)) &&
        // A worker that does not compare the folder asks again.
        (grant.folder === undefined || capabilities?.grant_folder === true),
    )
    .map(({ remember_offer: offer, policy_digest: digest, ...grant }) => ({
      ...grant,
      // Only an image that keeps the allow bound gets the rules, as
      // pending-control-wire's withoutUnparsedRemember.
      ...(capabilities?.session_allow_check === true && offer !== undefined
        ? { remember_offer: offer }
        : {}),
      // An older worker's strict grant refuses the field.
      ...(capabilities?.grant_policy === true && digest !== undefined
        ? { policy_digest: digest }
        : {}),
    }));
  return grants.length === 0 ? {} : { grants };
}
