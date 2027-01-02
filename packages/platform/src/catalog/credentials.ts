import { createPrivateKey } from "node:crypto";
import {
  type CatalogProvider,
  type CatalogProviderConfig,
  type CatalogRepository,
  type CredentialRef,
  GITHUB_API_BASE,
  isRegisteredGitHubApp,
  type JudgeProvider,
  type SessionCatalog,
  type SessionCatalogConfig,
} from "./catalog.ts";

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The entry's stored reference; the schema refuses an entry without one. */
export function credentialRefOf(auth: {
  stored?: string | undefined;
}): CredentialRef {
  return { stored: auth.stored as string };
}

/** The reference as `field: name`, for a message; never a value. */
export function describeCredentialRef(ref: CredentialRef): string {
  return `stored: ${ref.stored}`;
}

export class CatalogCredentialError extends Error {
  /** `path` is where the reference sits, e.g. `connections.<id>.auth`. */
  constructor(
    readonly path: string,
    readonly ref: CredentialRef,
    reason = "is not set",
  ) {
    super(`${path}.${describeCredentialRef(ref)} ${reason}`);
  }
}

/**
 * The egress proxy watches its responses for the value it injected, and a
 * streamed body is only checked for values at least this long (shorter ones
 * turn up in pack data by chance). A shorter credential would pass through
 * unchecked, so it is refused here instead.
 */
export const MIN_CREDENTIAL_BYTES = 8;

/** Why `value` cannot go into a header, or null when it can. */
export function credentialProblem(value: string): string | null {
  // It goes into a header as it is (or base64'd with the login): a
  // trailing newline from `echo` into a secret, say, would pass here and
  // be refused by the egress proxy on every call.
  if (hasControlCharacter(value) || value.trim() !== value) {
    return "has a control character or surrounding whitespace";
  }
  return Buffer.byteLength(value, "utf8") < MIN_CREDENTIAL_BYTES
    ? `is shorter than ${MIN_CREDENTIAL_BYTES} bytes`
    : null;
}

/** One reference's value, refused naming `path` when it cannot go into a header. */
export function resolveCredential(
  path: string,
  ref: CredentialRef,
  lookup: (ref: CredentialRef) => string | undefined,
): string {
  const value = lookup(ref);
  if (!value) throw new CatalogCredentialError(path, ref);
  const problem = credentialProblem(value);
  if (problem !== null) throw new CatalogCredentialError(path, ref, problem);
  return value;
}

/**
 * The resolved catalog. `lookup` hands back each reference's value, already
 * opened; an absent or empty value fails naming where the reference sits,
 * never a value.
 */
export function resolveSessionCatalog(
  config: SessionCatalogConfig,
  lookup: (ref: CredentialRef) => string | undefined,
): Pick<SessionCatalog, "repositories"> {
  const repositories: Record<string, CatalogRepository> = {};
  for (const [id, repository] of Object.entries(config.repositories)) {
    const { auth, ...rest } = repository;
    if (isRegisteredGitHubApp(auth)) {
      repositories[id] = {
        ...rest,
        auth: { kind: "github_app", registered: true },
      };
      continue;
    }
    const ref = credentialRefOf(auth);
    const path = `repositories.${id}.auth`;
    if (auth.kind === "github_app") {
      repositories[id] = {
        ...rest,
        auth: {
          kind: "github_app",
          // Both present: the schema refuses an entry with only some.
          app_id: auth.app_id as number,
          installation_id: auth.installation_id as number,
          api_base: auth.api_base ?? GITHUB_API_BASE,
          value: privateKeyPem(path, ref, lookup(ref)),
          ref,
        },
      };
    }
  }
  return { repositories };
}

/** A connection's provider with its credential looked up, or why it cannot be. */
export function resolveProvider(
  id: string,
  provider: Exclude<CatalogProviderConfig, { kind: "openai_decisions" }>,
  lookup: (ref: CredentialRef) => string | undefined,
): CatalogProvider;
export function resolveProvider(
  id: string,
  provider: CatalogProviderConfig,
  lookup: (ref: CredentialRef) => string | undefined,
): CatalogProvider | JudgeProvider;
export function resolveProvider(
  id: string,
  provider: CatalogProviderConfig,
  lookup: (ref: CredentialRef) => string | undefined,
): CatalogProvider | JudgeProvider {
  const { kind: authKind, ...fields } = provider.auth;
  const ref = credentialRefOf(fields);
  const value = resolveCredential(`connections.${id}.auth`, ref, lookup);
  const { billing, ...rest } = provider;
  return {
    ...rest,
    ...(billing === "none" ? { billing } : {}),
    auth: { kind: authKind, value, ref },
  } as CatalogProvider | JudgeProvider;
}

// A PEM spans lines, which a value pasted as one line carries as `\n`
// escapes. Parsed here so a key that cannot sign fails startup, not the
// first clone.
function privateKeyPem(
  path: string,
  ref: CredentialRef,
  raw: string | undefined,
): string {
  if (!raw) throw new CatalogCredentialError(path, ref);
  const pem = raw.replace(/\\n/g, "\n").trim();
  try {
    if (createPrivateKey(pem).asymmetricKeyType !== "rsa") throw new Error();
  } catch {
    throw new CatalogCredentialError(
      path,
      ref,
      "is not an RSA private key PEM",
    );
  }
  return pem;
}
