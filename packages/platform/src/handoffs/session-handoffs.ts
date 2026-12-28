import type {
  HandoffView,
  ListSessionHandoffsResponse,
  SessionId,
} from "@werft-ai/contracts";
import {
  type CompanyRules,
  checkedWith,
  maskForReader,
  SecretFilterError,
  withheldTextFor,
} from "@werft-ai/system";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
} from "../access-control/index.ts";
import type { CompanyMasking } from "../secrets/index.ts";
import { viewerFor } from "../sessions/index.ts";
import type { HandoffReader } from "./ports/handoff-reader.ts";

type Views = Awaited<ReturnType<HandoffReader["ofSession"]>>;

/** What the agents wrote each other, each text through `say`. */
function saying(views: Views, say: (text: string) => string): Views {
  const sayAny = (text: string | null) => (text === null ? null : say(text));
  const view = (one: HandoffView): HandoffView => ({
    ...one,
    title: sayAny(one.title),
    messages:
      one.messages?.map((message) => ({
        ...message,
        text: sayAny(message.text),
      })) ?? null,
  });
  return {
    ...views,
    received: views.received && view(views.received),
    given: views.given.map(view),
  };
}

/** The agents were left what these rules only hide from people. */
async function shownByRules(rules: CompanyRules, views: Views): Promise<Views> {
  try {
    return await checkedWith({ rules }, () => saying(views, maskForReader));
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    return saying(views, withheldTextFor);
  }
}

/**
 * The work a session was handed and handed on. Whoever may read the session
 * may ask, refused as `GET /v1/sessions/{id}` refuses.
 */
export function createSessionHandoffService(deps: {
  authorization: AuthorizationPolicy;
  handoffs: HandoffReader;
  company?: Pick<CompanyMasking, "rulesOf">;
}) {
  const { authorization, handoffs, company } = deps;
  return {
    async listHandoffs(
      actor: Caller,
      sessionId: SessionId,
    ): Promise<ListSessionHandoffsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const { viewer } = await viewerFor(authorization, actor);
      const views = await handoffs.ofSession(sessionId, viewer);
      const rules = await company?.rulesOf({ sessionId });
      return {
        session_id: sessionId,
        ...(rules ? await shownByRules(rules, views) : views),
      };
    },
  };
}
