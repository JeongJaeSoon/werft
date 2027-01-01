import { commonEn, commonJa, commonKo } from "../apps/web/src/i18n/common.ts";
import {
  permissionsEn,
  permissionsJa,
  permissionsKo,
} from "../apps/web/src/i18n/permissions.ts";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  actionAppliesTo,
  type PermissionSource,
} from "../packages/contracts/src/index.ts";
import { ASSIGNABLE_ACTIONS } from "../packages/platform/src/access-control/permission-policy.ts";
import {
  AGENT,
  on,
  onAgent,
  onSession,
  onWorkspace,
  PEOPLE,
  type Person,
  PLACE,
  reason,
  type World,
} from "../packages/platform/src/testing/decision-world.ts";

// The rows of the "Roles and permissions" page's action table, asked of the
// policy itself: `bun scripts/permission-matrix.ts <ko|en|ja>`.

export const LOCALES = ["ko", "en", "ja"] as const;
export type Locale = (typeof LOCALES)[number];
export type Cell = "yes" | "if" | "no" | "primary";
export const CELL_WORDS: Record<Locale, Record<Cell, string>> = {
  ko: { yes: "예", if: "조건부", no: "—", primary: "프라이머리 오너만" },
  en: { yes: "Yes", if: "Conditional", no: "—", primary: "Primary owner only" },
  ja: {
    yes: "はい",
    if: "条件付き",
    no: "—",
    primary: "プライマリーオーナーのみ",
  },
};

const NAMES: Record<Locale, Record<string, string>> = {
  ko: { ...commonKo, ...permissionsKo },
  en: { ...commonEn, ...permissionsEn },
  ja: { ...commonJa, ...permissionsJa },
};
/** The console's own name for the action. */
export function actionName(locale: Locale, action: AuthorizationAction) {
  const name = NAMES[locale][`permission.${action}`];
  if (name === undefined) throw new Error(`the console has no name: ${action}`);
  return name;
}

/** Allowed in every world, in some of them, or in none. */
export async function across(
  person: Person,
  worlds: readonly World[],
  ask: (person: Person, world: World) => Promise<string>,
): Promise<Exclude<Cell, "primary">> {
  const answers = await Promise.all(worlds.map((world) => ask(person, world)));
  const allowed = answers.filter((answer) => answer === "ok").length;
  return allowed === 0 ? "no" : allowed === worlds.length ? "yes" : "if";
}

/**
 * The person made the session, sees it, and may use the agent. It is frozen
 * and the far one is not, so an act on frozen sessions alone reads as "if".
 */
export const near = (person: Person): World => ({
  agents: {
    relationTo: async (_w, _a, userId) =>
      userId === PEOPLE.outside
        ? null
        : userId === PEOPLE.team_member
          ? "team_member"
          : "manager",
  },
  sessions: {
    frozen: async () => true,
    originOf: async () => ({
      creatorUserId: PEOPLE[person],
      creatorApiKeyId: null,
    }),
  },
});
/** Someone else's session, out of its share and out of the channel. */
export const far: World = {
  agents: {
    usageOf: async (_w, _a, who) =>
      who.userId === PEOPLE.outside
        ? { allowed: false }
        : { allowed: true, basis: "manager", teamId: null },
  },
  sessions: {
    visibleTo: async () => false,
    originOf: async () => ({
      creatorUserId: crypto.randomUUID(),
      creatorApiKeyId: null,
    }),
  },
  channelMembers: { membership: async () => "not_member" },
  conversations: {
    placeOf: async () => ({
      kind: "channel",
      agentId: AGENT,
      channelId: PLACE.channelId,
      private: true,
    }),
    isMember: async () => false,
  },
};

const TARGETS = [
  onAgent,
  onWorkspace,
  onSession,
  on("conversation"),
  on("surface_binding"),
  on("artifact"),
  on("mcp_server"),
  on("user"),
  on("team"),
];

/** What the policy lets a role, and the conversation itself narrows (`conversationRefusal`). */
const NARROWED: ReadonlySet<AuthorizationAction> = new Set([
  "conversation.hide",
  "conversation.delete",
]);

/** What the policy answers one person, with the rules assigned to them. */
export function personCell(
  person: Person,
  action: AuthorizationAction,
  sources: PermissionSource[] = [],
) {
  const target = TARGETS.find(({ kind }) => actionAppliesTo(action, kind));
  if (target === undefined) throw new Error(`no target for ${action}`);
  return across(person, [near(person), far], (who, world) =>
    reason(who, action, target, { ...world, sources }),
  );
}

/**
 * Workspace owner, manager and member of the team (or the agent), any other
 * member, whether it can be assigned.
 */
export async function actionCells(
  action: AuthorizationAction,
): Promise<[Cell, Cell, Cell, Cell, Cell]> {
  const cell = async (person: Person) => {
    const told = await personCell(person, action);
    return told === "yes" && NARROWED.has(action) ? "if" : told;
  };
  const admin = await cell("admin");
  return [
    admin === "no" && (await cell("primary")) !== "no" ? "primary" : admin,
    await cell("agent_admin"),
    await cell("team_member"),
    await cell("outside"),
    ASSIGNABLE_ACTIONS.has(action) ? "yes" : "no",
  ];
}

if (import.meta.main) {
  const locale = LOCALES.find((value) => value === process.argv[2]);
  if (locale === undefined) {
    throw new Error(
      `usage: bun scripts/permission-matrix.ts <${LOCALES.join("|")}>`,
    );
  }
  for (const action of AUTHORIZATION_ACTION_VALUES) {
    const cells = (await actionCells(action)).map((c) => CELL_WORDS[locale][c]);
    console.log(`| ${[actionName(locale, action), ...cells].join(" | ")} |`);
  }
}
