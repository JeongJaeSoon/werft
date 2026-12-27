import type {
  EndSessionPushRequest,
  ListSessionPushesResponse,
  SessionPush,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  consoleUserOf,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../../access-control/index.ts";
import type { SessionCatalog } from "../../catalog/index.ts";
import { pathNameOf } from "../../sessions/index.ts";
import type { PushLookStore } from "../ports/push-looks.ts";
import type { SessionPushRecords } from "../ports/session-pushes.ts";
import { type PushActor, receiptBy } from "./push-decision.ts";

/** The branch or tag on GitHub, of a repository cloned from `url`. */
function webUrlOf(url: string | undefined, ref: string): string | null {
  const path = url === undefined ? null : pathNameOf(url);
  if (url === undefined || path === null) return null;
  const name = ref.replace(/^refs\/(heads|tags)\//, "").split("/");
  return `${new URL(url).origin}/${path}/tree/${name.map(encodeURIComponent).join("/")}`;
}

/** What a session pushed, for whoever may read the session. */
export function createSessionPushList(deps: {
  authorization: AuthorizationPolicy;
  records: Pick<SessionPushRecords, "list">;
  looks: Pick<PushLookStore, "endByPerson">;
  catalog: Pick<SessionCatalog, "repositories">;
}) {
  const { authorization, records, looks, catalog } = deps;
  const list = async (
    caller: Caller,
    rawSessionId: string,
  ): Promise<ListSessionPushesResponse> => {
    const session = {
      kind: "session",
      id: rawSessionId.toLowerCase(),
    } as const;
    await requirePermitted(authorization, caller, "session.read", session);
    const items = await records.list(caller.ownerId, session.id);
    if (!items.some((push) => push.unconfirmed)) return { items };
    // The route that ends one takes a signed-in person alone.
    const endable =
      consoleUserOf(caller) !== null &&
      (await wouldAllow(authorization, caller, "session.submit", session));
    const { repositories } = catalog;
    return {
      items: items.map((push): SessionPush => {
        if (!push.unconfirmed) return push;
        const { repository_id: id, ref } = push;
        const url = Object.hasOwn(repositories, id)
          ? repositories[id]?.url
          : undefined;
        return { ...push, endable, url: webUrlOf(url, ref) };
      }),
    };
  };
  return {
    list,

    /**
     * A person who looked at GitHub says how an unconfirmed push ended:
     * whoever may write in the session, who could have it pushed again.
     */
    async end(
      actor: PushActor,
      at: { sessionId: string; pushId: string },
      { pushed }: EndSessionPushRequest,
    ): Promise<ListSessionPushesResponse> {
      const sessionId = at.sessionId.toLowerCase();
      await requirePermitted(authorization, actor.caller, "session.submit", {
        kind: "session",
        id: sessionId,
      });
      const ended = await looks.endByPerson({
        ownerId: actor.ownerId,
        sessionId,
        pushId: at.pushId.toLowerCase(),
        pushed,
        actor: receiptBy(actor).actor,
      });
      if (ended === null) throw NOT_FOUND();
      if (ended === "settled") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The push's end is known by now, or GitHub is still to be asked; read the list again",
        );
      }
      return list(actor.caller, sessionId);
    },
  };
}

export type SessionPushList = ReturnType<typeof createSessionPushList>;
