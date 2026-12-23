import { useManagesAgent } from "../../components/agent-access.tsx";
import { AgentPublicWebRead } from "../public-web-read.tsx";
import { AgentAddresses } from "./egress.tsx";
import { TabSection } from "./placement.tsx";
import { AgentWebSearch } from "./web-search.tsx";
import { AgentWorkspaceMcp } from "./workspace-mcp.tsx";

/** What the agent reaches outside, but Slack and GitHub, which have tabs of their own. */
export function ConnectTab({ agentId }: { readonly agentId: string }) {
  const manages = useManagesAgent();
  return (
    <>
      <TabSection anchor="con-mcp">
        <AgentWorkspaceMcp agentId={agentId} />
      </TabSection>
      {/* Its admins and the workspace's; the server refuses anyone else. */}
      {manages ? (
        <>
          <TabSection anchor="con-addr">
            <AgentAddresses agentId={agentId} />
          </TabSection>
          <TabSection anchor="con-web">
            <AgentWebSearch agentId={agentId} />
            <AgentPublicWebRead agentId={agentId} />
          </TabSection>
        </>
      ) : null}
    </>
  );
}
