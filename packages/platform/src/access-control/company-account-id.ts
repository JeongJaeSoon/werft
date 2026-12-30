// The id a company's service gives an account in its list, against the one it
// signs the account in by.

const ENTRA_HOSTS: ReadonlySet<string> = new Set([
  "login.microsoftonline.com",
  "login.microsoftonline.us",
  "login.partner.microsoftonline.cn",
]);

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isEntra = (issuer: string) =>
  URL.canParse(issuer) && ENTRA_HOSTS.has(new URL(issuer).hostname);

/**
 * The account's id where a sign-in says it apart from the subject: Entra ID
 * gives each app a subject of its own, and says the account's id in `oid`.
 * That claim means nothing at any other service.
 */
export const accountIdOf = (
  issuer: string,
  claims: Record<string, unknown>,
): string | null =>
  isEntra(issuer) && typeof claims.oid === "string" ? claims.oid : null;

/** Whether a sign-in may show the id its service's list has for the account. */
export const signInShowsId = (
  issuer: string,
  externalId: string | null,
): boolean =>
  externalId !== null && (!isEntra(issuer) || GUID.test(externalId));
