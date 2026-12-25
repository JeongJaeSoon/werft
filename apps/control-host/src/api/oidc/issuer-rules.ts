// The places where one provider differs from the specification. A provider
// is otherwise a row of settings, not code.

export const GOOGLE_ISSUER = "https://accounts.google.com";

/** Every spelling of the issuer the provider may put in an id_token's `iss`. */
export function tokenIssuers(issuer: string): string[] {
  // Google names its issuer with or without the scheme.
  return issuer === GOOGLE_ISSUER
    ? [GOOGLE_ISSUER, "accounts.google.com"]
    : [issuer];
}

/**
 * Why these rules for who may come in cannot be saved for this provider;
 * null when they can. On every issuer nobody joins by themselves without a
 * domain list: even a company's IdP holds guest and partner accounts. That
 * is judged when a change names who may join (`admissionChanged`), so a
 * provider saved before the rule keeps its other settings editable. Anyone
 * can make a Google account and Google always says whether the address is
 * verified, so there the address must be verified.
 */
export function policyProblem(
  issuer: string,
  policy: {
    allowedDomains: readonly string[];
    jitRole: "member" | null;
    requireVerifiedEmail: boolean;
  },
  admissionChanged: boolean,
): "verified_email_required" | "jit_requires_domains" | null {
  if (issuer === GOOGLE_ISSUER && !policy.requireVerifiedEmail) {
    return "verified_email_required";
  }
  return admissionChanged &&
    policy.jitRole !== null &&
    policy.allowedDomains.length === 0
    ? "jit_requires_domains"
    : null;
}

/** Extra authorization request parameters this provider understands. */
export function authorizationParams(
  issuer: string,
  allowedDomains: readonly string[],
): Record<string, string> {
  // Lets Google preselect the account; the domain is still enforced on the
  // id_token, never trusted from here.
  const [only] = allowedDomains;
  return issuer === GOOGLE_ISSUER && allowedDomains.length === 1 && only
    ? { hd: only }
    : {};
}

/**
 * Asks the provider to sign the person in again rather than send them back
 * on the sign-in it still holds, and to say when they signed in
 * (`auth_time`, which `max_age` makes required). A provider may ignore both:
 * what it answers is what is judged.
 */
export function reauthParams(issuer: string): Record<string, string> {
  return {
    max_age: "0",
    // Not a value Google documents for `prompt`.
    ...(issuer === GOOGLE_ISSUER ? {} : { prompt: "login" }),
  };
}
