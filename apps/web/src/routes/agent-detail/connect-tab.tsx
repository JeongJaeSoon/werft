import type { Agent } from "@werft-ai/contracts";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { AgentPublicWebRead } from "../public-web-read.tsx";
import { AgentAccountChannels } from "./agent-account-channels.tsx";
import { AgentAddresses } from "./egress.tsx";
import { TabSection } from "./placement.tsx";
import { AgentSecrets, HiddenSecrets } from "./secrets.tsx";
import { CutSecrets } from "./team-review.tsx";
import { AgentWebSearch } from "./web-search.tsx";
import { AgentWorkspaceMcp } from "./workspace-mcp.tsx";

/** What the agent reaches outside, but Slack and GitHub, which have tabs of their own. */
export function ConnectTab({ agent }: { readonly agent: Agent }) {
  const manages = useManagesAgent();
  return (
    <>
      <TabSection anchor="con-mcp">
        <AgentWorkspaceMcp agentId={agent.id} />
        <AgentAccountChannels agent={agent} manages={manages} />
      </TabSection>
      {/* Its admins and the workspace's; the server refuses anyone else. */}
      {manages ? (
        <TabSection anchor="con-addr">
          <AgentAddresses agentId={agent.id} />
        </TabSection>
      ) : null}
      <TabSection anchor="con-secret">
        {manages ? (
          <>
            <CutSecrets agentId={agent.id} />
            <AgentSecrets agent={agent} />
          </>
        ) : (
          <HiddenSecrets />
        )}
      </TabSection>
      {manages ? (
        <TabSection anchor="con-web">
          <AgentWebSearch agentId={agent.id} />
          <AgentPublicWebRead agentId={agent.id} />
        </TabSection>
      ) : null}
    </>
  );
}
