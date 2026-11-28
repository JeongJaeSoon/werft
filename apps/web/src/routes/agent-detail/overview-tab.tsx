import type { AgentDetail } from "@werft-ai/contracts";
import type { ReactNode } from "react";
import {
  AgentGlance,
  AgentReadiness,
  AgentRecentSessions,
} from "./overview.tsx";

export function OverviewTab({
  detail,
  toRelease,
  releaseLink,
}: {
  readonly detail: AgentDetail;
  readonly toRelease: ReactNode;
  readonly releaseLink: ReactNode;
}) {
  return (
    <>
      <AgentGlance detail={detail} />
      <AgentReadiness
        detail={detail}
        toRelease={toRelease}
        releaseLink={releaseLink}
      />
      <AgentRecentSessions agentId={detail.agent.id} />
    </>
  );
}
