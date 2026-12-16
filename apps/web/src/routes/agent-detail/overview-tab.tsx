import type { AgentDetail } from "@werft-ai/contracts";
import type { ComponentProps, ReactNode } from "react";
import {
  AgentGlance,
  AgentReadiness,
  AgentRecentSessions,
} from "./overview.tsx";

export function OverviewTab({
  detail,
  toRelease,
  releaseLink,
  activation,
}: {
  readonly detail: AgentDetail;
  readonly toRelease: ReactNode;
  readonly releaseLink: ReactNode;
  readonly activation: ComponentProps<typeof AgentReadiness>["activation"];
}) {
  return (
    <>
      <AgentGlance detail={detail} />
      <AgentReadiness
        detail={detail}
        toRelease={toRelease}
        releaseLink={releaseLink}
        activation={activation}
      />
      <AgentRecentSessions agentId={detail.agent.id} />
    </>
  );
}
