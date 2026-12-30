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

/**
 * What the service's list has for the account, where it is an id: null where
 * it has none, or, at Entra ID, one that is not an object's. That is a name,
 * which another account may be given later.
 */
export const listedIdOf = (
  issuer: string,
  externalId: string | null,
): string | null =>
  externalId !== null && (!isEntra(issuer) || GUID.test(externalId))
    ? externalId
    : null;
