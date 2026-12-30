import { createHash, timingSafeEqual } from "node:crypto";
import {
  type CreateDirectoryTokenResponse,
  DIRECTORY_PEOPLE_CHANGED,
  type FinishDirectoryConnectRequest,
  LOGIN_FLOW_TTL_MINUTES,
  type LoginDirectoryResponse,
  type LoginDirectoryView,
  SCIM_BASE_PATH,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  asLoginMethodOwner,
  type Caller,
  type LoginDirectoryAdminStore,
  type LoginDirectoryRecord,
  type LoginDirectoryStore,
  type LoginProviderStore,
  requireLoginMethodOwner,
  requireSignInAdmin,
  SessionServiceError,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { z } from "zod";
import { consentRefused, type GoogleDirectory } from "./google-directory.ts";
import { createCookieSealer } from "./oidc/flow-cookie.ts";
import { GOOGLE_ISSUER, OidcUnavailableError } from "./oidc/index.ts";

/** Not the sign-in's: neither flow can end the other's. */
export const DIRECTORY_FLOW_COOKIE_NAME = "__Host-werft_directory_flow";

const flowSchema = z.object({
  providerId: z.string(),
  sessionId: z.string(),
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  startedAt: z.number(),
});

const NOT_FOUND = () =>
  new SessionServiceError("NOT_FOUND", "No such sign-in provider");

const conflict = (
  reason: "provider_off" | typeof DIRECTORY_PEOPLE_CHANGED,
  message: string,
) =>
  new SessionServiceError("REVISION_CONFLICT", message, undefined, {
    reason_code: reason,
  });

function taken<T extends { outcome: string }>(
  stored: T,
): Exclude<T, { outcome: "not_found" | "provider_off" }> {
  if (stored.outcome === "not_found") throw NOT_FOUND();
  if (stored.outcome === "provider_off") {
    throw conflict("provider_off", "Turn the provider on first");
  }
  return stored as Exclude<T, { outcome: "not_found" | "provider_off" }>;
}

function viewOf(record: LoginDirectoryRecord): LoginDirectoryView {
  const { broken, heardAt, toConfirm } = record;
  return {
    state: broken
      ? "broken"
      : toConfirm === null
        ? "on"
        : // With nobody to ask about, it is on in a moment by itself.
          heardAt === null || toConfirm.length === 0
          ? "checking"
          : "confirm",
    connected_at: record.connectedAt.toISOString(),
    account_email: record.accountEmail,
    heard_at: heardAt?.toISOString() ?? null,
    broken: broken && {
      since: broken.since.toISOString(),
      reason: broken.reason,
    },
    to_confirm: (toConfirm ?? []).map(({ userId, displayName }) => ({
      user_id: userId,
      display_name: displayName,
    })),
  };
}

/** The primary owner's side of following a sign-in provider's accounts. */
export function createLoginDirectoryAdmin(deps: {
  authorization: AuthorizationPolicy;
  store: LoginDirectoryAdminStore;
  directories: Pick<LoginDirectoryStore, "actOnNews">;
  providers: Pick<LoginProviderStore, "findForSignIn">;
  google: Pick<GoogleDirectory, "askConsent" | "takeConsent">;
  /** Runs the checks that are due, without waiting for them. */
  checkNow(): void;
  flowKey: Buffer;
  consoleOrigin: string | null;
  logger: StructuredLogger;
}) {
  const { store, consoleOrigin, google } = deps;
  const sealer = createCookieSealer(
    deps.flowKey,
    DIRECTORY_FLOW_COOKIE_NAME,
    (value) => flowSchema.safeParse(value).data ?? null,
  );
  const owner = (caller: Caller) =>
    requireLoginMethodOwner(deps.authorization, caller);
  const asOwner = <T>(caller: Caller, write: () => Promise<T>) =>
    asLoginMethodOwner(deps.authorization, caller, write);

  async function current(id: string): Promise<LoginDirectoryResponse> {
    const found = await store.find(id);
    if (found === null) throw NOT_FOUND();
    const kind = found.provider.issuer === GOOGLE_ISSUER ? "google" : "scim";
    return {
      kind,
      scim_url:
        kind === "google" || consoleOrigin === null
          ? null
          : `${new URL(consoleOrigin).origin}${SCIM_BASE_PATH}/${id}`,
      directory: found.directory && viewOf(found.directory),
      to_connect: (await store.toConnectOnceDeleted(id)).map(
        ({ userId, displayName, email, stuck }) => ({
          user_id: userId,
          display_name: displayName,
          email,
          stuck,
        }),
      ),
    };
  }

  /** The provider's, once it is one followed this way. */
  async function requireKind(id: string, kind: LoginDirectoryResponse["kind"]) {
    if ((await current(id)).kind !== kind) {
      throw new SessionServiceError(
        "BAD_REQUEST",
        "This provider is not followed this way",
      );
    }
  }

  /** The provider as the consent is asked of it, on and with its client. */
  async function googleClient(id: string) {
    const found = await deps.providers.findForSignIn(id);
    if (found === null) throw NOT_FOUND();
    const { provider, clientSecret } = found;
    if (consoleOrigin === null || (provider.enabled && clientSecret === null)) {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "This installation's settings cannot ask for the consent now",
      );
    }
    if (!provider.enabled || clientSecret === null) {
      throw conflict("provider_off", "Turn the provider on first");
    }
    return { provider, clientSecret };
  }

  return {
    async get(caller: Caller, id: string): Promise<LoginDirectoryResponse> {
      await requireSignInAdmin(deps.authorization, caller);
      return current(id);
    },

    async createToken(
      caller: Caller,
      id: string,
    ): Promise<CreateDirectoryTokenResponse> {
      const audit = await owner(caller);
      await requireKind(id, "scim");
      const token = mint("directoryToken");
      taken(
        await asOwner(caller, () =>
          store.setScimToken({
            providerId: id,
            tokenHash: createHash("sha256").update(token).digest(),
            audit,
          }),
        ),
      );
      return { ...(await current(id)), token };
    },

    async startGoogle(
      caller: Caller,
      id: string,
      sessionId: string | undefined,
    ): Promise<{ authorizationUrl: string; cookieValue: string }> {
      await owner(caller);
      await requireKind(id, "google");
      const { authorizationUrl, ...flow } = google.askConsent(
        await googleClient(id),
      );
      return {
        authorizationUrl,
        cookieValue: sealer.seal({
          ...flow,
          providerId: id,
          sessionId: sessionId ?? "",
          startedAt: Date.now(),
        }),
      };
    },

    async finishGoogle(
      caller: Caller,
      id: string,
      input: FinishDirectoryConnectRequest & {
        sessionId: string | undefined;
        cookieValue: string | undefined;
      },
    ): Promise<LoginDirectoryResponse> {
      const audit = await owner(caller);
      const client = await googleClient(id);
      const flow = sealer.open(input.cookieValue);
      const age = Date.now() - (flow?.startedAt ?? 0);
      if (
        flow === null ||
        flow.providerId !== id ||
        flow.sessionId !== input.sessionId ||
        age > LOGIN_FLOW_TTL_MINUTES * 60_000 ||
        !timingSafeEqual(digest(flow.state), digest(input.state))
      ) {
        throw consentRefused("consent_not_proven");
      }
      const answered = {
        code: input.code,
        responseIssuer: input.iss,
        nonce: flow.nonce,
        verifier: flow.verifier,
      };
      const consent = await google
        .takeConsent(client, answered)
        .catch((error) => {
          if (!(error instanceof OidcUnavailableError)) throw error;
          deps.logger.warn("Google did not answer a consent", {
            provider_id: id,
            error: error.message,
          });
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "Google did not answer, try again later",
            { afterSeconds: 1 },
          );
        });
      taken(
        await asOwner(caller, () =>
          store.connectGoogle({ providerId: id, ...consent, audit }),
        ),
      );
      deps.checkNow();
      return current(id);
    },

    async confirm(
      caller: Caller,
      id: string,
      userIds: readonly string[],
    ): Promise<LoginDirectoryResponse> {
      const audit = await owner(caller);
      const { outcome } = taken(
        await asOwner(caller, () =>
          store.confirm({ providerId: id, userIds, audit }),
        ),
      );
      if (outcome === "changed") {
        throw conflict(
          DIRECTORY_PEOPLE_CHANGED,
          "Those off at the provider changed since they were read; read them again",
        );
      }
      await deps.directories.actOnNews();
      return current(id);
    },

    async disconnect(caller: Caller, id: string): Promise<void> {
      const audit = await owner(caller);
      taken(
        await asOwner(caller, () =>
          store.disconnect({ providerId: id, audit }),
        ),
      );
    },
  };
}
export type LoginDirectoryAdmin = ReturnType<typeof createLoginDirectoryAdmin>;

const digest = (text: string) => createHash("sha256").update(text).digest();
