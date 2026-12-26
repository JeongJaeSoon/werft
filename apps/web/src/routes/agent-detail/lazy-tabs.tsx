import { Await, lazyRouteComponent } from "@tanstack/react-router";
import type { Agent, AgentDetail } from "@werft-ai/contracts";
import { Skeleton } from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { published } from "../../components/agent-state.tsx";

const SlackTab = lazyRouteComponent(() => import("./slack.tsx"));
const GitHubTab = lazyRouteComponent(() => import("./github.tsx"));

const LOADING = <Skeleton shape="block" height="24rem" decorative />;

function TabContent({
  preload,
  children,
}: {
  readonly preload: (() => Promise<void> | undefined) | undefined;
  readonly children: ReactNode;
}) {
  // TanStack clears preload after loading. Keep the same promise through
  // Suspense retries so the lazy component never has to call use() itself.
  const [ready] = useState(preload);
  if (!ready) return children;
  return (
    <Await promise={ready} fallback={LOADING}>
      {() => children}
    </Await>
  );
}

/** Loaded on first open, then kept mounted so leaving the tab keeps a draft. */
export function SlackPanel({
  agent,
  activeSettings,
  mounted,
}: {
  readonly agent: Agent;
  readonly activeSettings: AgentDetail["active_settings"];
  readonly mounted: boolean;
}) {
  if (!mounted) return null;
  return (
    <TabContent preload={SlackTab.preload}>
      <SlackTab
        agentId={agent.id}
        slug={agent.slug}
        name={agent.name}
        active={published(agent)}
        activeSettings={activeSettings}
        dmEnabled={agent.dm_enabled}
      />
    </TabContent>
  );
}

export function GitHubPanel({
  detail,
  mounted,
}: {
  readonly detail: AgentDetail;
  readonly mounted: boolean;
}) {
  if (!mounted) return null;
  return (
    <TabContent preload={GitHubTab.preload}>
      <GitHubTab detail={detail} />
    </TabContent>
  );
}
