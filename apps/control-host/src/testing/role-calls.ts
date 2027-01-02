// Test fixtures only: the rows of docs/architecture/role-access.md, and the
// request each of their cells makes.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { RUNTIME_KIND_VALUES } from "@werft-ai/contracts";
import { idOf } from "@werft-ai/db/testing/people";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { PASSWORD, PEOPLE, type Person, type RoleWorld } from "./role-world.ts";
import { type Operation, sample } from "./sample-request.ts";

export const TABLE = new URL(
  "../../../../docs/architecture/role-access.md",
  import.meta.url,
);

export const ROLES = {
  프라이머리: "primary",
  오너: "owner",
  관리자: "manager",
  "팀 멤버": "teamMember",
  멤버: "member",
  게스트: "guest",
  "로그인 안 함": "anonymous",
  "개인 키": "personalKey",
  "에이전트 키": "agentKey",
} as const;
/** The columns of the table of the keys that hold one scope. */
const SCOPES = {
  read: "read",
  write: "write",
  control: "control",
  approve: "approve",
  recover: "recover",
} as const;
export type Role =
  | (typeof ROLES)[keyof typeof ROLES]
  | (typeof SCOPES)[keyof typeof SCOPES];

export type Row = {
  what: string;
  target: string;
  cells: Partial<Record<Role, string>>;
  source: string;
  operations: string[];
};

/** The rows of the tables of the roles, then those of the scopes. */
export function tableRows(text = readFileSync(TABLE, "utf8")): Row[] {
  return [ROLES, SCOPES].flatMap((columns) => {
    const roles = Object.values(columns);
    return text.split("\n").flatMap((line) => {
      const cells = line.split("|").map((cell) => cell.trim());
      const [, what = "", target = "", ...rest] = cells;
      if (cells.length !== roles.length + 6 || /^(---|하는 일)/.test(what)) {
        return [];
      }
      const [source = "", api = ""] = rest.slice(roles.length);
      return {
        what,
        target,
        cells: Object.fromEntries(roles.map((role, at) => [role, rest[at]])),
        source,
        operations: [...api.matchAll(/`([^`]+)`/g)].map(([, id]) => id ?? ""),
      };
    });
  });
}

type Values = Record<string, unknown>;
type Shaped = { ids?: Values; query?: Values; body?: Values };
type Shape = (world: RoleWorld, role: Role, target: string) => Shaped;

/** The one a role that is no person's own things are of. */
export const personOf = (role: Role): Person =>
  PEOPLE.find((one) => one === role) ?? "primary";

const session =
  (of: keyof RoleWorld["sessions"]): Shape =>
  (world) => ({
    ids: { ...world.made[of], "sessions/id": world.sessions[of] },
    query: { session_id: world.sessions[of] },
  });

const SESSIONS: Record<string, keyof RoleWorld["sessions"]> = {
  "담당 팀이 보는 세션": "team",
  "공개 채널의 세션": "channel",
  "다른 사람이 혼자 보는 세션": "alone",
  "에이전트 키가 시작한 세션": "byKey",
  "요청한 사람이 떠나 멈춘 세션": "frozen",
  "보기만 하는 세션": "viewOnly",
  "들어가 있는 비공개 채널의 세션": "privateIn",
  "들어가 있지 않은 비공개 채널의 세션": "privateOut",
};

/** What each target of the table is, where it is not the world's usual. */
const TARGETS: Record<string, Shape> = {
  "자기 것": ({ keys }) => ({ ids: { "api-keys/id": keys.own } }),
  "에이전트의 공개 채널": ({ made }) => ({ ids: made.channel }),
  ...Object.fromEntries(
    Object.entries(SESSIONS).map(([target, of]) => [target, session(of)]),
  ),
  "담당 팀이 보는 세션을 닫는 결정": (...at) => ({
    ...session("team")(...at),
    body: { decision: "close", target_turn_id: undefined },
  }),
  "에이전트 키": (world) => ({
    ids: { "api-keys/id": world.keys.agent },
    body: { kind: "agent", agent_id: world.agentId },
  }),
  "자기 사용량": () => ({ query: { scope: "me" } }),
  "워크스페이스 전체": () => ({ query: { scope: "installation" } }),
  "에이전트 하나": (world) => ({
    query: { scope: "agent", agent_id: world.agentId },
  }),
  "다른 사람이 만든 루틴": (world) => ({
    ids: { "routines/id": world.routines.starter },
  }),
  "팀 멤버가 만든 루틴": (world) => ({
    ids: { "routines/id": world.routines.teamMember },
  }),
};

const addOrRemove = (name: string) => () => ({ body: { [name]: [] } });
const toolPermission = (tool: string) => () => ({
  body: {
    permissions: { [tool]: "ask" },
    expected_permissions: { [tool]: "allow" },
  },
});
const schedule = { kind: "daily", time: "09:00" };
const time = { schedule, time_zone: "Asia/Seoul" };
const routine: Shape = (world) => ({
  body: { ...time, binding_id: world.bindingId },
});
const myRoutine: Shape = ({ ids }) => ({
  ids: { "routines/id": ids.ownRoutine },
  body: { revision: 1 },
});
const turn: Shape = () => ({ body: { target_turn_id: "1" } });
const engine: Shape = () => ({
  ids: { "engines/engine": RUNTIME_KIND_VALUES[0] },
});
const skillName: Shape = ({ ids }) => ({
  ids: { "skills/name": "a-skill" },
  body: { version_id: ids["versions/id"], mode: "required" },
});
const home: Shape = () => ({ ids: { "view-marks/view": "home" } });
const monitored = {
  target: { destination: "langfuse", region: "jp", project_id: "a" },
  signals: ["traces"],
};
const reason = {
  justification_category: "other",
  justification: "a reason",
  justification_reference: "a reference",
};
const apiConnection: Shape = () => ({
  body: {
    hosts: [{ host: "api.example.com" }],
    fields: [{ field_no: 1, env_name: "A_NAME", placement: "bearer" }],
  },
});
const reset: Shape = () => ({ body: { current_password: PASSWORD } });
const card = { model: TEST_MODEL, capabilities: { mcp: null } };

/** What the schema's smallest request does not say. */
const REQUESTS: Record<string, Shape> = {
  activateAgent: (world) => ({ body: { settings_id: world.releaseId } }),
  addAgentAdditionalTeam: (world) => ({ body: { team_id: world.otherTeamId } }),
  saveAgentSettings: (world) => ({
    body: {
      version_id: world.ids.versionId,
      connection_id: world.connectionId,
    },
  }),
  addAgentManager: (world) => ({ body: { user_id: idOf(world.people.other) } }),
  addTeamMember: (world) => ({ body: { user_id: idOf(world.people.other) } }),
  answerPendingRequest: ({ requests }, _, target) => ({
    body: { request_id: requests[SESSIONS[target] ?? "team"] },
  }),
  assignAgentManager: (world) => ({
    body: { user_id: idOf(world.people.other) },
  }),
  auditReadConversation: () => ({ body: reason }),
  auditReadSession: () => ({ body: reason }),
  auditReadSessionToolCalls: () => ({ body: reason }),
  completeSlackInstall: (world) => ({
    body: { agent_id: world.agentId, code: "a" },
  }),
  completeSlackSystemAppInstall: () => ({ body: { code: "a" } }),
  cancelConversationDeletion: ({ ids }) => ({
    ids: { "hidden-conversations/id": ids.deletion },
  }),
  connectEngineMonitoring: (...at) => ({ ...engine(...at), body: monitored }),
  disconnectEngineMonitoring: engine,
  testEngineMonitoring: engine,
  connectMonitoring: () => ({ body: monitored }),
  createAgent: (world) => ({
    body: { managing_team_id: world.teamId, card },
  }),
  createAgentApiConnection: apiConnection,
  createAgentRoutine: routine,
  previewAgentRoutine: routine,
  createApiConnection: apiConnection,
  createMyRoutine: () => ({ body: time }),
  continueSessionTurn: ({ cutOff }, _, target) => ({
    ids: {
      "sessions/id": target.includes("혼자") ? cutOff.alone : cutOff.team,
    },
  }),
  decideSessionRecovery: (world, role, target) =>
    target.endsWith("닫는 결정") ? {} : turn(world, role, target),
  deleteAgentSkillAttachment: skillName,
  deleteMemoryFileLines: () => ({ body: { revision: 2, lines: [1] } }),
  deleteMyRoutine: myRoutine,
  deleteWorkspaceSkillAttachment: skillName,
  getMemoryHeldRevision: () => ({ ids: { "{document_id}/revision": 3 } }),
  interruptSession: turn,
  moveDmMessage: () => ({
    body: { from_topic_id: null, to: { kind: "new_thread" } },
  }),
  patchSlackBinding: () => ({
    body: { channel_id: "C0HIDE", listen: "mention" },
  }),
  pauseMyRoutine: myRoutine,
  putAgentSkillAttachment: skillName,
  putWorkspaceGitHubAppWebhookSecret: () => ({
    body: { secret: randomUUID() },
  }),
  putWorkspaceSkillAttachment: skillName,
  rearmSessionWait: ({ wait }) => ({ body: { type: "wait", id: wait } }),
  revertMemoryFile: () => ({ body: { revision: 2 } }),
  revertSkill: ({ ids }) => ({
    ids: { "skills/name": "a-skill" },
    body: {
      version_id: ids["versions/id"],
      expected_version_id: ids["versions/id"],
    },
  }),
  startMyRoutine: myRoutine,
  startTeamTalkTaskDraft: ({ ownTeamTalk }) => ({
    ids: { "task-drafts/turn_id": ownTeamTalk.turnId },
  }),
  login: ({ people }, role) => ({
    body: {
      email: `${idOf(people[personOf(role)])}@example.invalid`,
      password: PASSWORD,
    },
  }),
  checkPasswordReset: ({ links }) => ({ body: { token: links.reset } }),
  resetPassword: ({ links }) => ({
    body: { token: links.reset, password: PASSWORD },
  }),
  checkInvite: ({ links }) => ({ body: { token: links.invite } }),
  acceptInvite: ({ links }) => ({
    body: { token: links.invite, password: PASSWORD, display_name: "a name" },
  }),
  startProviderInvite: ({ links }) => ({
    body: { invite_token: links.invite },
  }),
  createSession: (world) => ({ body: { agent_id: world.agentId } }),
  // Without an endpoint, so that the answer waits for no name to resolve.
  createSettingsConnection: () => ({ body: { kind: "litellm" } }),
  createWorkspaceMcpServer: () => ({
    body: { url: "https://mcp.example.com/", auth_kind: "none" },
  }),
  deleteConversation: ({ talks }) => ({
    body: { conversation: talks.deleted.topicId },
  }),
  hideConversation: ({ talks }) => ({
    body: { conversation: talks.hidden.topicId },
  }),
  previewConversationHiding: ({ talks }) => ({
    query: { conversation: talks.hidden.topicId },
  }),
  deleteMemoryFiles: (world) => ({
    body: { files: [{ document_id: world.memoryFile, revision: 2 }] },
  }),
  editMyRoutine: (...at) => ({
    ...myRoutine(...at),
    body: { ...time, revision: 1 },
  }),
  editRoutine: () => ({ body: time }),
  getUsageAgentCosts: (world) => ({ query: { ids: world.agentId } }),
  issuePasswordReset: reset,
  listConversationMemory: (world) => ({
    query: { conversation: world.sessions.channel },
  }),
  lookupSlackChannels: () => ({ query: { ids: "C0123456789" } }),
  markViewSeen: home,
  moveMemoryFiles: (world) => ({
    body: {
      to: { kind: "team", team_id: world.teamId },
      files: [{ document_id: world.memoryFile, revision: 2 }],
    },
  }),
  previewAgentManagingTeamChange: (world) => ({
    query: { team_id: world.otherTeamId },
  }),
  previewMemoryFiles: (world) => ({
    body: { document_ids: [world.memoryFile] },
  }),
  putAchievementJudge: () => ({ body: { on_idle: true } }),
  putAgentBuiltinTools: toolPermission("web"),
  putAgentRoutineDigest: () => ({ body: { enabled: true } }),
  setChannelReading: () => ({ body: { channel_search: true } }),
  setSharedChannels: () => ({ body: { shared_channel_files: true } }),
  setWebSearch: () => ({ body: { web_search: true } }),
  updateAuthMe: () => ({ body: { display_name: "a name" } }),
  updatePullRequest: () => ({ body: { title: "a title" } }),
  putAgentWorkspaceMcpServers: addOrRemove("add_server_ids"),
  putAgentWorkspaceMcpTools: toolPermission("a_tool"),
  putWorkspaceMcpTools: toolPermission("a_tool"),
  putSlackAppBots: addOrRemove("add_user_ids"),
  readViewMark: home,
  setAgentManagingTeam: (world) => ({ body: { team_id: world.otherTeamId } }),
  setRoutineChannels: addOrRemove("add_channel_ids"),
  setSettingsConnectionModels: addOrRemove("add_models"),
  startMyLoginMethodLink: reset,
  startReauth: () => ({
    body: { action: { kind: "link_login_method", provider_id: randomUUID() } },
  }),
  transferPrimaryOwner: (world) => ({
    body: { current_password: PASSWORD, user_id: idOf(world.people.owner) },
  }),
  turnOnAssistant: (world) => ({
    body: {
      connection_id: world.connectionId,
      model: TEST_MODEL,
      usage: { scope: "workspace", teams: [] },
    },
  }),
  updateAchievementCategory: () => ({ body: { name: "a name" } }),
  updateAgent: () => ({ body: { name: "a name" } }),
  updateApiConnection: () => ({ body: { methods: ["GET"] } }),
  updateCredentialLifetimes: () => ({ body: { web_session_max_days: 30 } }),
  updateLoginProvider: () => ({ body: { display_name: "a name" } }),
};

/** What an id of a path is, unless the target or the operation says. */
const usualIds = (world: RoleWorld, role: Role): Values => {
  const other = idOf(world.people.other);
  return {
    ...world.made.team,
    ...world.ids,
    "follow-ups/follow_up_id": world.followUp,
    "{document_id}/revision": 1,
    "workspaces/id": world.workspaceId,
    "agents/id": world.agentId,
    "teams/team_id": world.teamId,
    "sessions/id": world.sessions.team,
    "members/user_id": other,
    "members/userId": other,
    "users/user_id": other,
    "managers/user_id": other,
    "api-keys/id": world.keys.agent,
    "api-keys/key_id": world.keys.other,
    "connections/id": world.connectionId,
    "slack-bindings/binding_id": world.bindingId,
    "conversation-turns/turn_id": world.thread.turnId,
    "conversations/conversation_id": world.dm.conversationId,
    "task-proposals/proposal_id": world.proposalId,
    "waits/wait_id": world.wait,
    "files/document_id": world.memoryFile,
    "held/document_id": world.memoryFile,
    "revisions/document_id": world.memoryFile,
    "changes/revision": 2,
    "topics/topic_id": world.dms[personOf(role)]?.topicId,
    "turns/turn_id": 1,
  };
};

/** The request of one cell: the operation, on the target, by the role. */
export function requestOf(
  operation: Operation,
  target: string,
  world: RoleWorld,
  role: Role,
) {
  const shapes = [TARGETS[target], REQUESTS[operation.id]].map(
    (shape) => shape?.(world, role, target) ?? {},
  );
  const ids = Object.assign(
    usualIds(world, role),
    ...shapes.map((one) => one.ids),
  );
  const parts = operation.path.split("/");
  const path = parts
    .map((part, at) => {
      const name = /^\{(.+)\}$/.exec(part)?.[1];
      if (name === undefined) return part;
      const known = ids[`${parts[at - 1]}/${name}`];
      if (known !== undefined) return known;
      // One of none, which will do where whoever may not is told 403.
      const declared = operation.parameters.find((one) => one.name === name);
      return sample(declared?.schema ?? {});
    })
    .join("/");
  const said = Object.assign({}, ...shapes.map((one) => one.query));
  const search = new URLSearchParams();
  const headers = new Headers(world.credentials[role]);
  for (const {
    name,
    in: place,
    required,
    schema = {},
  } of operation.parameters) {
    if (place === "header" && required) {
      headers.set(
        name,
        name === "If-Match"
          ? "1"
          : name === "Idempotency-Key"
            ? randomUUID()
            : String(sample(schema)),
      );
    }
    if (place !== "query") continue;
    const value = said[name] ?? (required ? sample(schema) : undefined);
    if (value !== undefined) search.set(name, String(value));
  }
  const { body } = operation;
  let sent: string | null = null;
  if (body) {
    headers.set("Content-Type", body.type);
    if (body.type.includes("json")) {
      sent = JSON.stringify(
        Object.assign(
          sample(body.schema) as Values,
          ...shapes.map((one) => one.body),
        ),
      );
    } else {
      sent = "a";
    }
  }
  return {
    path: search.size > 0 ? `${path}?${search}` : path,
    init: {
      method: operation.method,
      headers,
      body: sent,
      redirect: "manual" as const,
    },
  };
}
