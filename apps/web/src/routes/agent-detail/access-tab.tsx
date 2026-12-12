import type { AgentDetail } from "@werft-ai/contracts";
import type { RefObject } from "react";
import type { Outcome } from "../../components/outcome.tsx";
import { Credentials } from "./credentials.tsx";
import { AgentEgress } from "./egress.tsx";
import { AgentPackages } from "./packages.tsx";
import { type Place, type Placed, PlacedOutcome } from "./placement.tsx";
import { AgentSkills } from "./skills.tsx";
import { AgentWorkspaceMcp } from "./workspace-mcp.tsx";

export function AccessTab({
  detail,
  placed,
  outcomeAt,
  unbound,
  credentialsTitle,
}: {
  readonly detail: AgentDetail;
  readonly placed: Placed | null;
  readonly outcomeAt: (at: Place) => (outcome: Outcome | null) => void;
  readonly unbound: readonly string[] | null;
  readonly credentialsTitle: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <>
      <AgentWorkspaceMcp
        agentId={detail.agent.id}
        result={<PlacedOutcome placed={placed} at="workspaceMcp" />}
        onOutcome={outcomeAt("workspaceMcp")}
      />
      <AgentSkills
        detail={detail}
        result={<PlacedOutcome placed={placed} at="skills" />}
        onOutcome={outcomeAt("skills")}
      />
      <AgentPackages detail={detail} />
      <AgentEgress agentId={detail.agent.id} />
      <Credentials
        detail={detail}
        missing={unbound ?? []}
        titleRef={credentialsTitle}
        result={<PlacedOutcome placed={placed} at="credentials" />}
        onOutcome={outcomeAt("credentials")}
      />
    </>
  );
}
