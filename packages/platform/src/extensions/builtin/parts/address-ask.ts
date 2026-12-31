import { ADDRESS_ASK_TOOL, ADDRESS_ASK_WHY_MAX } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  maskForReader,
} from "@werft-ai/system";
import { z } from "zod";
import type { AuthorizationPolicy } from "../../../access-control/index.ts";
import type { AddressAskStore } from "../../ports/address-ask-store.ts";
import {
  errorResult,
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpToolResult,
  werftTool,
} from "../part.ts";
import { personHolds, personReads } from "../person-holds.ts";

const DESCRIPTION =
  "Shows the person who asked a card that offers to ask the workspace's owners to allow an address this session was refused. Nothing is asked until they press it, and a workspace owner then decides. Offer it only for an address the work needs. It says when that person cannot send such a request, and who can.";

const said = (value: Record<string, unknown>): WerftMcpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

/** The turn a call is made in, by the server's records alone. */
export type AddressAskTurn = {
  workspaceId: string;
  agentId: string;
  /** The people whose requests it runs. */
  askers: readonly string[];
  handed: boolean;
  outsiders: boolean;
};

export function addressAskPart(deps: {
  store: AddressAskStore;
  authorization: AuthorizationPolicy;
  /** Null for a call whose turn is over. */
  turnOf(call: WerftMcpCall): Promise<AddressAskTurn | null>;
  consoleOrigin: string | null;
  checked?: CheckedForWorkspace;
}): WerftMcpPart {
  const { checked = checkedByWerft } = deps;
  return {
    tools: [
      {
        ...werftTool({
          name: ADDRESS_ASK_TOOL,
          description: DESCRIPTION,
          input: z.strictObject({
            host: z
              .string()
              .min(1)
              .max(253)
              .describe(
                "The refused address: a name or IP, no scheme or path.",
              ),
            port: z
              .number()
              .int()
              .min(1)
              .max(65_535)
              .optional()
              .describe("Left out: the port it was last refused at."),
            why: z
              .string()
              .trim()
              .min(1)
              .max(ADDRESS_ASK_WHY_MAX)
              .describe(
                "One sentence on what the work needs it for. The card and the request show it.",
              ),
          }),
          async call({ host, port, why }, call) {
            const turn = await deps.turnOf(call);
            if (turn === null) return errorResult(agentError("TURN_OVER"));
            if (turn.handed) {
              return errorResult(agentError("ADDRESS_ASK_HANDED"));
            }
            if (turn.outsiders) {
              return errorResult(agentError("ADDRESS_ASK_OUTSIDERS"));
            }
            const { workspaceId, agentId, askers } = turn;
            if (askers.length === 0) {
              return errorResult(agentError("NO_PERSON_ASKED"));
            }
            let to: { userId: string; ownTurnsOnly: boolean } | undefined;
            for (const asker of askers) {
              const person = { workspaceId, agentId, userId: asker };
              // The card tells what the session's work is for.
              const reads = await personReads(
                deps.authorization,
                person,
                call.sessionId,
                call.requestId,
              );
              if (!reads) continue;
              const manages = await personHolds(
                deps.authorization,
                person,
                "egress_request.create",
                call.requestId,
              );
              // A manager's request is taken wherever the address was refused.
              if (manages || to?.ownTurnsOnly !== false) {
                to = { userId: asker, ownTurnsOnly: !manages };
              }
            }
            if (to === undefined) {
              return errorResult(agentError("ADDRESS_ASK_NEEDS_MANAGER"));
            }
            const answer = await deps.store.offer({
              workspaceId,
              agentId,
              sessionId: call.sessionId,
              attemptId: call.attemptId,
              ...to,
              host,
              port,
              // The card, its button and the owners' request all hold it.
              why: await checked({ workspaceId }, () => maskForReader(why)),
            });
            switch (answer.outcome) {
              case "turn_over":
                return errorResult(agentError("TURN_OVER"));
              case "not_refused":
                return errorResult(
                  agentError("ADDRESS_NOT_REFUSED_HERE", { fill: { host } }),
                );
              case "not_theirs":
                return errorResult(agentError("ADDRESS_ASK_NEEDS_MANAGER"));
              case "allowed":
                return errorResult(
                  agentError("ADDRESS_OPEN_NOW", { fill: { host } }),
                );
              case "blocked":
                return errorResult(
                  agentError("ADDRESS_SHUT", {
                    fill: { host },
                    place: { consoleOrigin: deps.consoleOrigin },
                  }),
                );
              case "not_opened":
                return errorResult(
                  agentError("ADDRESS_NOT_OPENED", { fill: { host } }),
                );
              case "returned":
                return errorResult(
                  agentError("ADDRESS_ASK_TURNED_DOWN", {
                    fill: { host },
                    place: { consoleOrigin: deps.consoleOrigin, agentId },
                  }),
                );
              case "shown_before":
                return said({
                  state: "shown_already",
                  address: { host: answer.host, port: answer.port },
                  note: "No new card was shown: the one for this address is in the thread already and waits for the person to press it. Nothing was asked yet.",
                });
              case "asked":
                return said({
                  state: "asked_already",
                  address: { host: answer.host, port: answer.port },
                  note: "No new card was shown: a request for this address is open already. It waits for a workspace owner's answer.",
                });
              case "offered":
                return said({
                  state: "card_shown",
                  address: { host: answer.host, port: answer.port },
                  why: answer.why,
                  note: "The card waits for the person to press it. Nothing was asked yet, and you are not told when it is.",
                });
            }
          },
        }),
        writes: true,
      },
    ],
  };
}
