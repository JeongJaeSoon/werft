import type {
  AgentGitHubSettingsRow,
  AgentRelease,
  RepositoryCeiling,
  SpecSource,
} from "@werft-ai/contracts";
import type { WorkspaceRulesOf } from "@werft-ai/system";
import type {
  ReadingPolicy,
  SessionPlaceOf,
  SessionToolsGate,
} from "../access-control/index.ts";
import type { CallerLimitGate } from "../access-control/ports/agent-caller-limits-store.ts";
import type { SessionCatalogView } from "../catalog/index.ts";
import type { SessionExtensionsDeps } from "../extensions/index.ts";
import type { SessionLimits, Setting } from "../limits/index.ts";
import { readInputLimits } from "./input-limits.ts";
import type { AgentReleaseLookup } from "./named-release.ts";
import type { OriginWording } from "./ports/origin-wording.ts";
import type { SessionControl } from "./ports/session-control.ts";
import type { SessionFleetReader } from "./ports/session-fleet.ts";
import type { SessionPlaceObserver } from "./ports/session-place-observer.ts";
import type { SessionStartChannels } from "./ports/session-start-channels.ts";
import type { SessionThreadStore } from "./ports/session-threads.ts";
import type {
  InputAcceptance,
  SessionReader,
} from "./ports/session-unit-of-work.ts";

export type SessionServiceDeps = {
  // The words of the surface whose part in the acceptance refuses an input.
  originWording?: OriginWording;
  authorization: ReadingPolicy;
  inputs: InputAcceptance;
  controls: SessionControl;
  reader: SessionReader;
  catalog: SessionCatalogView;
  // Resolves a release a session pins; absent, no session may name one.
  releases?: AgentReleaseLookup & {
    resolveRelease(
      workspaceId: string,
      releaseId: string,
    ): Promise<
      Pick<
        AgentRelease,
        | "id"
        | "agent_id"
        | "connection_id"
        | "repository_id"
        | "runtime_config_snapshot"
        | "effective_tools"
        | "policy_pins"
        | "approved_at"
      >
    >;
    // The active release of the release's agent, or null.
    activeReleaseOf(workspaceId: string, id: string): Promise<string | null>;
    // Why a new session cannot run the release (paused or archived agent,
    // release never approved), or null.
    notRunnableReason(
      workspaceId: string,
      release: Pick<AgentRelease, "agent_id" | "approved_at">,
    ): Promise<"agent_inactive" | "settings_unapproved" | null>;
    agentGitHubSettings(
      agentId: string,
    ): Promise<AgentGitHubSettingsRow | null>;
    // Null allows none.
    repositoryCeiling(workspaceId: string): Promise<RepositoryCeiling | null>;
  };
  extensions?: SessionExtensionsDeps;
  // Names the Slack channel a session or turn started in, for the caller;
  // absent, `slack_channel` stays null.
  slackChannels?: SessionStartChannels;
  callerLimits?: CallerLimitGate;
  // Whether a worker image the scheduler would launch the session's spec on
  // is listed (`launchableImagesFor`); absent, every spec has one.
  launchable?: (spec: SpecSource) => boolean;
  // Read once per admission or detail, which then holds that one read.
  // Throws InstallationConfigUnavailableError while a limit cannot be read.
  limits: Setting<SessionLimits>;
  // Asks Slack again about the channels a session's answers land in, before
  // a turn is queued on it. Required, so a host that leaves it out does not
  // build: the MCP egress alone would ask only once a word grew old.
  place: SessionPlaceObserver;
  // Whether the channel a session starts in lets it clone. Absent, a start
  // names its repository all the same, and the worker gateway refuses it.
  tools?: SessionToolsGate;
  fleet?: SessionFleetReader;
  // The workspace's masking rules, for the titles and file names people read.
  // Absent, Werft's own alone check a title.
  rulesOf?: WorkspaceRulesOf;
  // Which conversation a session is a thread of. Absent, none is of any.
  threads?: SessionThreadStore;
  now?: () => Date;
};

/** What the parts of the session service that queue or control turns share. */
export function sessionServiceKit(deps: SessionServiceDeps) {
  const inputLimits = () => readInputLimits(deps.limits);
  const now = deps.now ?? (() => new Date());
  // Before a turn is queued, whatever surface it came from: a channel the
  // session answers in may have been shared since with no event to say so.
  // Slack not answering unconfirms the channel, which refuses the turn's MCP
  // calls; it refuses no input.
  async function observePlace(
    of: SessionPlaceOf,
    asked: readonly string[] = [],
  ): Promise<void> {
    await deps.place
      .observe(of, { asked, staleOnly: false })
      .catch(() => undefined);
  }
  return { inputLimits, now, observePlace };
}
