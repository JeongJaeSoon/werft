import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import type {
  EgressCaStatus,
  RotateEgressCaRequest,
  RotateEgressCaResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import { p256Spki } from "./egress-ca-x509.ts";
import { egressHostOf } from "./egress-destinations-service.ts";
import type { EgressCaStore, EgressCaView } from "./ports/egress-ca.ts";

// The installation's certificate authority for inspected HTTPS. Owners and
// admins read it and rotate it from a signed-in console session; the egress
// proxy asks for leaves. Only public certificates pass through here: the
// store signs, and hands out no key.

const statusOf = (view: EgressCaView): EgressCaStatus => ({
  items: view.records.map((record) => ({
    id: record.id,
    state: record.state,
    fingerprint: record.fingerprint,
    certificate: new X509Certificate(record.certificate).toString(),
    created_at: record.createdAt.toISOString(),
    expires_at: record.notAfter.toISOString(),
    trusted_until: record.trustedUntil?.toISOString() ?? null,
  })),
  waiting: view.waiting,
});

export function createEgressCaService(deps: {
  authorization: AuthorizationPolicy;
  store: EgressCaStore;
}) {
  const { authorization, store } = deps;

  /** The signed-in owner or admin; an API key is refused whatever its scopes. */
  async function manager(caller: Caller): Promise<string> {
    await requirePermitted(
      authorization,
      caller,
      "installation.settings.manage",
      {
        kind: "workspace",
        id: caller.ownerId,
      },
    );
    const user = consoleUserOf(caller);
    if (user === null) {
      throw consoleSessionRequired(
        "The certificate authority is read and rotated from a signed-in console session, not with an API key",
      );
    }
    return user.id;
  }

  return {
    async status(caller: Caller): Promise<EgressCaStatus> {
      await manager(caller);
      return statusOf(await store.read());
    },

    async rotate(
      caller: Caller,
      body: RotateEgressCaRequest,
    ): Promise<RotateEgressCaResponse> {
      const actorUserId = await manager(caller);
      const rotated = await store.rotate({
        principal: caller,
        actorUserId,
        workspaceId: caller.ownerId,
        mode: body.mode,
      });
      if (rotated.outcome !== "rotated") {
        throw rotated.outcome === "actor_inactive"
          ? ACTOR_INACTIVE()
          : new SessionServiceError(
              "REVISION_CONFLICT",
              "A rotation is already waiting to take over; send mode now to put it in place at once",
              undefined,
              { reason_code: "rotation_pending" },
            );
      }
      return { ...statusOf(rotated.view), receipt_id: rotated.receiptId };
    },
  };
}

export type EgressCaService = ReturnType<typeof createEgressCaService>;

/**
 * A leaf for the egress proxy: one exact DNS name, in the form it is kept,
 * and a P-256 public key. Null for a wildcard, an address, any other
 * spelling of a name, or any other key; nothing is signed then.
 */
export async function signEgressLeaf(
  store: Pick<EgressCaStore, "signLeaf">,
  input: { host: string; publicKey: Uint8Array },
): Promise<{ certificate: Uint8Array; notAfter: Date } | null> {
  const subjectSpki = p256Spki(input.publicKey);
  if (
    subjectSpki === null ||
    isIP(input.host) !== 0 ||
    egressHostOf(input.host) !== input.host
  ) {
    return null;
  }
  return store.signLeaf({ host: input.host, subjectSpki });
}
