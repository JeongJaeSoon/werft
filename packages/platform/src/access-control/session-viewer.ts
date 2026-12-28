import type { Principal } from "@werft-ai/contracts";
import type {
  SessionOrigin,
  SessionViewerIdentity,
} from "../sessions/ports/session-share-store.ts";

/** A personal key looks as its creator; an agent key is no member and looks as itself. */
export function viewerOf(reading: {
  principal: Principal;
  keyCreator?: { userId: string };
  keyAgentId?: string;
}): SessionViewerIdentity {
  const { principal } = reading;
  if (principal.kind === "user")
    return { userId: principal.id, apiKeyId: null, keyAgentId: null };
  if (principal.kind === "api_key") {
    return {
      userId: reading.keyCreator?.userId ?? null,
      apiKeyId: principal.id,
      keyAgentId: reading.keyAgentId ?? null,
    };
  }
  // An allowed bot looks as its agent, as that agent's key does.
  return {
    userId: null,
    apiKeyId: null,
    keyAgentId: reading.keyAgentId ?? null,
  };
}

export const same = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/** Whose session it is: the person it was made for, or the key of one no person is behind. */
export const holds = (origin: SessionOrigin, viewer: SessionViewerIdentity) =>
  origin.creatorUserId === null
    ? same(origin.creatorApiKeyId, viewer.apiKeyId)
    : same(origin.creatorUserId, viewer.userId);
