import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  APPROVAL_PLACE_VALUES,
  type ApprovalPlace,
  AUTHORIZATION_ACTION_VALUES,
  RELATION_VALUES,
  relationHolds,
  type SessionShareScope,
} from "../packages/contracts/src/index.ts";
import { createPostgresSessionShareStore } from "../packages/db/src/access-control/session-shares.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import {
  channelContexts,
  conversations,
  memberships,
  memberTeamMembers,
  memberTeams,
  sessionShares,
  sessionShareTargets,
  sessions,
  slackInstallations,
  surfaceBindings,
  users,
  workspaces,
} from "../packages/db/src/schema.ts";
import {
  joinFixtureTeam,
  managedAllAlong,
} from "../packages/db/src/testing/fixture-team.ts";
import {
  makeFixtureRelease,
  sessionPinColumns,
} from "../packages/db/src/testing/spec-pins.ts";
import {
  needsOf,
  RELATION_ACTIONS,
} from "../packages/platform/src/access-control/action-rules.ts";
import { decideUsage } from "../packages/platform/src/access-control/agent-usage-decision.ts";
import { approves } from "../packages/platform/src/access-control/approvers.ts";
import { permissionSources } from "../packages/platform/src/access-control/permission-policy.ts";
import {
  MEMORY_FOLDER_TABLE,
  type MemoryAudience,
  type MemoryFolderKey,
  memoryFoldersFor,
} from "../packages/platform/src/memory/memory-folders.ts";
import {
  AGENT,
  on,
  onAgent,
  onSession,
  onWorkspace,
  PEOPLE,
  type Person,
  PLACE,
  RELEASE,
  reason,
  roleOf,
  WORKSPACE,
  type World,
} from "../packages/platform/src/testing/decision-world.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";
import {
  across,
  actionCells,
  actionName,
  CELL_WORDS,
  type Cell,
  LOCALES,
  type Locale,
} from "../scripts/permission-matrix.ts";

// The tables of the "Roles and permissions" page say what the judging
// functions answer, in each language. `bun scripts/permission-matrix.ts <lang>`
// prints the action table's rows again after a rule changed.

const pageOf = (name: string) =>
  Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      readFileSync(
        join(
          import.meta.dir,
          "../apps/docs/content/docs",
          `${name}${locale === "ko" ? "" : `.${locale}`}.mdx`,
        ),
        "utf8",
      ),
    ]),
  ) as Record<Locale, string>;
const roles = pageOf("roles-and-permissions");
const agentPermissions = pageOf("agents/permissions");

/** The body rows of every table under the `##` heading with this id. */
function rowsUnder(locale: Locale, id: string): string[][] {
  return tableRows(sectionOf(roles[locale], `[#${id}]`, /\n## /));
}

function sectionOf(page: string, heading: string, next: RegExp): string {
  const after = page.split(`${heading}\n`)[1];
  if (after === undefined) throw new Error(`no heading ${heading}`);
  return after.split(next)[0] ?? "";
}

function tableRows(section: string): string[][] {
  return section.split(/\n(?!\|)/).flatMap((block) =>
    block
      .split("\n")
      .filter((line) => line.startsWith("|"))
      .slice(2)
      .map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      ),
  );
}

/** Holds a table's cells after its label column to `expected`, by position. */
function holds(
  id: string,
  expected: readonly (readonly Cell[])[],
  rows: (locale: Locale) => string[][] = (locale) => rowsUnder(locale, id),
) {
  for (const locale of LOCALES) {
    expect({
      locale,
      cells: rows(locale).map((row) =>
        row.slice(1, 1 + (expected[0]?.length ?? 0)),
      ),
    }).toEqual({
      locale,
      cells: expected.map((row) => row.map((cell) => CELL_WORDS[locale][cell])),
    });
  }
}

const cellsOf = (
  people: readonly Person[],
  worlds: readonly World[],
  ask: (person: Person, world: World) => Promise<string>,
) => Promise.all(people.map((person) => across(person, worlds, ask)));

test("every action has one row, under the console's name, with the policy's answers", async () => {
  const expected = await Promise.all(
    AUTHORIZATION_ACTION_VALUES.map(async (action) => ({
      action,
      cells: await actionCells(action),
    })),
  );
  for (const locale of LOCALES) {
    const rows = rowsUnder(locale, "all-actions");
    expect(rows.map((row) => row.slice(0, 6)).sort()).toEqual(
      expected
        .map(({ action, cells }) => [
          actionName(locale, action),
          ...cells.map((cell) => CELL_WORDS[locale][cell]),
        ])
        .sort(),
    );
    // A cell that depends on something says on what.
    const unexplained = rows.filter(
      (row) => row.includes(CELL_WORDS[locale].if) && row[6] === "",
    );
    expect(unexplained).toEqual([]);
  }
});

test("the primary owner's own acts, and the denial that does not reach them", async () => {
  const both = ["primary", "admin"] as const;
  const denied = (person: Person) => {
    const policy = {
      version: 1 as const,
      workspace_id: WORKSPACE,
      roles: [],
      assignments: [
        {
          target: { kind: "user" as const, id: PEOPLE[person] },
          permissions: [
            { action: "audit_log.read" as const, effect: "deny" as const },
          ],
          roles: [],
        },
      ],
    };
    return permissionSources(
      policy,
      PEOPLE[person],
      new Set(),
      person === "primary",
    );
  };
  const actions = [...RELATION_ACTIONS].filter(
    (action) => needsOf(action)?.workspace === "primary_owner",
  );
  const expected = await Promise.all(
    actions.map((action) =>
      cellsOf(both, [{}], (person, world) =>
        reason(
          person,
          action,
          action === "session.audit_read"
            ? onSession
            : action === "audit_target.list"
              ? on("user")
              : onWorkspace,
          world,
        ),
      ),
    ),
  );
  holds("primary-owner", [
    ...expected,
    await cellsOf(both, [{}], (person) =>
      reason(person, "audit_log.read", onWorkspace, {
        sources: denied(person),
      }),
    ),
  ]);
  for (const locale of LOCALES) {
    expect(
      rowsUnder(locale, "primary-owner")
        .slice(0, -1)
        .map(([name]) => name),
    ).toEqual(actions.map((action) => actionName(locale, action)));
  }
});

test("what each relation to an agent lets a person do", async () => {
  // An agent only its teams use; `outside` is in one of them or is not.
  const agentOpenTo = (listed: boolean): World => ({
    agents: {
      usageOf: async (_w, _a, who) =>
        decideUsage({
          scope: "private",
          agentKey: false,
          personless: false,
          workspaceAdmin: who.role === "owner",
          named: who.userId === PEOPLE.agent_admin,
          usageTeams:
            listed && who.userId === PEOPLE.outside ? [randomUUID()] : [],
          teams:
            who.userId === PEOPLE.team_member
              ? [{ teamId: randomUUID(), relation: "team_member" }]
              : who.userId === PEOPLE.team
                ? [{ teamId: randomUUID(), relation: "team_viewer" }]
                : [],
        }),
    },
  });
  const start = {
    ...on("session"),
    id: null,
    agent_id: AGENT,
    release_id: RELEASE,
  };
  const rows = [
    ["agent.read", onAgent],
    ["agent.manage", onAgent],
    ["usage.agent_read", onAgent],
    ["session.submit", start],
    ["session.submit", onSession],
  ] as const;
  holds(
    "agent-relations",
    await Promise.all(
      rows.map(async ([action, target]) => {
        const ask = (person: Person, world: World) =>
          reason(person, action, target, world);
        return [
          ...(await cellsOf(
            ["admin", "agent_admin", "team_member", "team", "outside"],
            [agentOpenTo(true)],
            ask,
          )),
          await across("outside", [agentOpenTo(false)], ask),
        ];
      }),
    ),
  );
});

test("what someone who sees a session may do on it", async () => {
  // Made by a person, or by a key or a bot; the agent theirs to use or not.
  const made = (creatorUserId: string | null) =>
    [true, false].map(
      (usable): World => ({
        agents: {
          usageOf: async (_w, _a, who) =>
            usable || who.userId !== PEOPLE.outside
              ? { allowed: true, basis: "public", teamId: null }
              : { allowed: false },
        },
        sessions: {
          originOf: async () => ({
            creatorUserId,
            creatorApiKeyId: creatorUserId === null ? randomUUID() : null,
          }),
        },
      }),
    );
  const others = [...made(randomUUID()), ...made(null)];
  const viewOnly = others.map(
    (world): World => ({
      ...world,
      sessions: { ...world.sessions, shareAccess: async () => "view" },
    }),
  );
  holds(
    "session-acts",
    await Promise.all(
      (
        [
          "session.submit",
          "session.control",
          "session.rename",
          "session.share",
          "session.recover",
        ] as const
      ).map(async (action) => {
        const ask = (person: Person, world: World) =>
          reason(person, action, onSession, world);
        return [
          await across("outside", made(PEOPLE.outside), ask),
          ...(await cellsOf(
            ["outside", "agent_admin", "team_member", "admin"],
            others,
            ask,
          )),
          await across("outside", viewOnly, ask),
        ];
      }),
    ),
  );
});

test("who answers a request, by where it was asked", async () => {
  const places = [
    "private_session",
    "console",
    "api",
    "public_channel",
    "private_channel",
    "dm",
    "scheduled",
  ] as const satisfies readonly ApprovalPlace[];
  expect([...places].sort()).toEqual([...APPROVAL_PLACE_VALUES].sort());
  const requester = randomUUID();
  const answer = async (place: ApprovalPlace, userId: string) => {
    const answers = await Promise.all(
      (["member", "not_member"] as const).map((membership) =>
        approves(
          {
            place,
            workspaceId: WORKSPACE,
            agentId: AGENT,
            requesterUserId: requester,
            holderUserId: requester,
            channels: place === "private_channel" ? [PLACE] : [],
          },
          {
            userId,
            role: userId === PEOPLE.admin ? "owner" : "member",
            relationToAgent: async () =>
              userId === PEOPLE.agent_admin
                ? "manager"
                : userId === PEOPLE.team_member
                  ? "team_member"
                  : null,
          },
          { answerMembership: async () => membership },
        ),
      ),
    );
    return answers.every(Boolean) ? "yes" : answers.some(Boolean) ? "if" : "no";
  };
  holds(
    "approvals",
    await Promise.all(
      places.map((place) =>
        Promise.all(
          [
            requester,
            PEOPLE.agent_admin,
            PEOPLE.team_member,
            PEOPLE.admin,
            PEOPLE.outside,
          ].map((userId) => answer(place, userId)),
        ),
      ),
    ),
  );
});

test("what a change of managing team does is the same table everywhere", () => {
  const rows = Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      tableRows(
        sectionOf(agentPermissions[locale], "[#change-team]", /\n###+ /),
      ),
    ]),
  ) as Record<Locale, string[][]>;
  const architecture = readFileSync(
    join(import.meta.dir, "../docs/architecture/permissions.md"),
    "utf8",
  );
  expect(rows.ko.length).toBeGreaterThan(0);
  expect(
    tableRows(sectionOf(architecture, "## 담당 팀을 바꾸면", /\n## /)),
  ).toEqual(rows.ko);
  for (const locale of LOCALES) {
    expect({ locale, widths: rows[locale].map((row) => row.length) }).toEqual({
      locale,
      widths: rows.ko.map(() => 4),
    });
  }
});

test("the relations of the architecture page are the code's, in its order", () => {
  const page = readFileSync(
    join(import.meta.dir, "../docs/architecture/permissions.md"),
    "utf8",
  );
  const written = tableRows(
    sectionOf(page, "### 관계와 품는 것", /\n##+ /),
  ).map(([kind = "", relations = ""]) => [
    kind.replaceAll("`", ""),
    relations.replaceAll("`", "").split(" ⊃ "),
  ]);
  expect(Object.fromEntries(written)).toEqual(RELATION_VALUES);
  // The page writes them in one line, each holding every one to its right.
  for (const [kind, relations] of Object.entries(RELATION_VALUES)) {
    relations.forEach((held, at) => {
      expect(
        relations.map((needed) =>
          relationHolds(
            kind as keyof typeof RELATION_VALUES,
            held,
            needed as never,
          ),
        ),
      ).toEqual(relations.map((_, below) => below >= at));
    });
  }
});

describe("the folders of an agent's memory", () => {
  const memory = pageOf("agents/memory");
  const HEADINGS: Record<Locale, string> = {
    ko: "폴더 [#folders]",
    en: "Folders [#folders]",
    ja: "フォルダ [#folders]",
  };
  const at = { slackTeamId: "T1", channelId: "C1" };
  // In the order of the pages' rows.
  const PLACES: MemoryAudience[] = [
    { kind: "workspace" },
    { kind: "managing_team", teamId: "team" },
    { kind: "person", userId: "user", teamId: "team" },
    { kind: "person", userId: "user", teamId: null },
    { kind: "channel", ...at },
    { kind: "shared_channel", ...at },
    { kind: "members" },
    { kind: "unknown" },
  ];
  type Folder = MemoryFolderKey["kind"];
  const WORDS: Record<Locale, Record<Folder | "none", string>> = {
    ko: {
      everyone: "모두",
      team: "담당 팀",
      person: "나",
      channel: "그 채널",
      shared_channel: "그 채널(회사 밖 사람이 있을 때의 것)",
      none: "없음",
    },
    en: {
      everyone: "everyone",
      team: "managing team",
      person: "me",
      channel: "that channel",
      shared_channel:
        "that channel (its folder for when someone from outside is there)",
      none: "none",
    },
    ja: {
      everyone: "全員",
      team: "担当チーム",
      person: "自分",
      channel: "そのチャンネル",
      shared_channel: "そのチャンネル（社外の人がいるときのもの）",
      none: "なし",
    },
  };
  const cell = (locale: Locale, folders: readonly Folder[]) =>
    folders.length === 0
      ? WORDS[locale].none
      : folders
          .map((folder) => WORDS[locale][folder])
          .join(locale === "ja" ? "、" : ", ");

  test("each page's table is the one a turn is judged by", () => {
    for (const locale of LOCALES) {
      const rows = tableRows(
        sectionOf(memory[locale], `## ${HEADINGS[locale]}`, /\n###+ /),
      );
      expect({
        locale,
        cells: rows.map(([, ...cells]) =>
          cells.map((text) => text.toLowerCase()),
        ),
      }).toEqual({
        locale,
        cells: PLACES.map((audience) => {
          const { read, write } = memoryFoldersFor([audience]);
          return [
            cell(
              locale,
              read.map(({ kind }) => kind),
            ),
            cell(locale, write === null ? [] : [write.kind]),
          ];
        }),
      });
    }
  });

  test("so is the architecture page's, by the audience's own name", () => {
    const rows = tableRows(
      sectionOf(
        readFileSync(
          join(import.meta.dir, "../docs/architecture/permissions.md"),
          "utf8",
        ),
        "## 기억의 폴더",
        /\n## /,
      ),
    );
    expect(
      rows.map(([, audience, reads, writes]) => [
        audience,
        reads?.replace("(안쪽일 때)", ""),
        writes,
      ]),
    ).toEqual(
      Object.entries(MEMORY_FOLDER_TABLE).map(([audience, row]) => [
        `\`${audience}\``,
        cell("ko", row.reads),
        cell("ko", row.writes === null ? [] : [row.writes]),
      ]),
    );
  });
});

describe("who sees a session", () => {
  let client: PGlite;
  let db: Database;
  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db
      .insert(workspaces)
      .values({ id: WORKSPACE, slug: "ws-docs", name: "ws" });
    for (const [person, id] of Object.entries(PEOPLE)) {
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: person,
      });
      await db.insert(memberships).values({
        workspaceId: WORKSPACE,
        userId: id,
        role: roleOf(person as Person),
      });
    }
  }, 60_000);
  afterAll(() => client.close());

  test("by its share, for its maker, whom it names, and everyone else", async () => {
    const maker = PEOPLE.outside;
    const named = PEOPLE.team;
    const releaseId = await makeFixtureRelease(db, { workspaceId: WORKSPACE });
    await joinFixtureTeam(db, WORKSPACE, PEOPLE.agent_admin);
    const bystander = randomUUID();
    await db.insert(users).values({
      id: bystander,
      email: `${bystander}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "bystander",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: WORKSPACE, userId: bystander, role: "member" });
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId: WORKSPACE, name: "named" });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: WORKSPACE,
      teamId,
      userId: named,
    });

    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases);
    const agentId = release?.agentId as string;
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: WORKSPACE,
      appId: "A0DOCS",
      teamId: "T0DOCS",
    });
    const channel = async (
      channelId: string,
      surfaceKind: "private_channel" | "public_channel",
    ) => {
      const id = randomUUID();
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId: WORKSPACE,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind,
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
      await db.insert(channelContexts).values({
        id: randomUUID(),
        workspaceId: WORKSPACE,
        teamId: "T0DOCS",
        channelId,
      });
      await db.insert(conversations).values({
        id,
        workspaceId: WORKSPACE,
        agentId,
        kind: "channel",
        teamId: "T0DOCS",
        channelId,
      });
      return id;
    };
    const session = async (
      scope: SessionShareScope,
      parentConversationId?: string,
    ) => {
      const id = randomUUID();
      await db.insert(sessions).values({
        id,
        ownerId: WORKSPACE,
        workspaceId: WORKSPACE,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        ...sessionPinColumns(),
        agentReleaseId: releaseId,
        createdByUserId: maker,
        ...(parentConversationId ? { parentConversationId } : {}),
      });
      await db.insert(sessionShares).values({
        sessionId: id,
        ownerId: WORKSPACE,
        workspaceId: WORKSPACE,
        scope,
      });
      if (scope === "people" || scope === "team") {
        await db.insert(sessionShareTargets).values({
          id: randomUUID(),
          workspaceId: WORKSPACE,
          sessionId: id,
          ...(scope === "people" ? { userId: named } : { teamId }),
        });
      }
      return id;
    };
    const made = [
      await session("private"),
      await session("people"),
      await session("team"),
      await session("workspace"),
      await session(
        "private_channel",
        await channel("C0PRIV", "private_channel"),
      ),
      await session("workspace", await channel("C0OPEN", "public_channel")),
    ];
    const store = createPostgresSessionShareStore(db);
    // Asked through the policy, in the channel and out of it.
    const worlds = [true, false].map(
      (inChannel): World => ({
        sessions: store,
        agents: { usableAgents: async () => [agentId] },
        channelMembers: { isMember: async () => inChannel },
      }),
    );
    // The policy asks as `outside`; the store is told who that is here.
    const as = (userId: string, world: World): World => ({
      ...world,
      sessions: {
        ...store,
        visibleTo: (owner, id, viewer) =>
          store.visibleTo(owner, id, { ...viewer, userId }),
      },
    });
    holds(
      "session-viewers",
      await Promise.all(
        made.map((id) =>
          Promise.all(
            [maker, named, PEOPLE.agent_admin, PEOPLE.admin, bystander].map(
              (userId) =>
                across(
                  userId === PEOPLE.admin ? "admin" : "outside",
                  worlds,
                  (person, world) =>
                    reason(
                      person,
                      "session.read",
                      on("session", id),
                      as(userId, world),
                    ),
                ),
            ),
          ),
        ),
      ),
    );
  }, 60_000);

  test("after its agent's managing team changed, went back, and was deleted", async () => {
    const maker = PEOPLE.outside;
    const [first, second] = [PEOPLE.team, PEOPLE.agent_admin];
    const releaseId = await makeFixtureRelease(db, { workspaceId: WORKSPACE });
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, releaseId));
    const agentId = release?.agentId as string;
    const team = async (userId: string) => {
      const id = randomUUID();
      await db
        .insert(memberTeams)
        .values({ id, workspaceId: WORKSPACE, name: id });
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: WORKSPACE,
        teamId: id,
        userId,
      });
      return id;
    };
    const firstTeam = await team(first);
    const secondTeam = await team(second);
    const manage = async (managingTeamId: string) => {
      // PGlite's clock counts milliseconds: a session made in the same one
      // would be the next team's.
      await Bun.sleep(2);
      await db
        .update(schema.agents)
        .set({ managingTeamId })
        .where(eq(schema.agents.id, agentId));
    };
    const session = async () => {
      const id = randomUUID();
      await db.insert(sessions).values({
        id,
        ownerId: WORKSPACE,
        workspaceId: WORKSPACE,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        ...sessionPinColumns(),
        agentReleaseId: releaseId,
        createdByUserId: maker,
      });
      await db.insert(sessionShares).values({
        sessionId: id,
        ownerId: WORKSPACE,
        workspaceId: WORKSPACE,
        scope: "workspace",
      });
      return id;
    };
    const store = createPostgresSessionShareStore(db);
    const seenBy = (id: string, thenTeam: string, nowTeam: string) =>
      Promise.all(
        [maker, thenTeam, nowTeam, PEOPLE.admin].map((userId) =>
          across(
            userId === PEOPLE.admin ? "admin" : "outside",
            [
              {
                sessions: {
                  ...store,
                  visibleTo: (owner, session, viewer) =>
                    store.visibleTo(owner, session, { ...viewer, userId }),
                },
                agents: { usableAgents: async () => [agentId] },
              },
            ],
            (person, world) =>
              reason(person, "session.read", on("session", id), world),
          ),
        ),
      );

    await managedAllAlong(db, agentId, firstTeam);
    const ofFirst = await session();
    await manage(secondTeam);
    const changed = await seenBy(ofFirst, first, second);
    const ofSecond = await session();
    await manage(firstTeam);
    const back = await seenBy(ofSecond, second, first);
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, secondTeam));
    const deleted = await seenBy(ofSecond, second, first);
    holds("past-team-sessions", [changed, back, deleted], (locale) =>
      tableRows(
        sectionOf(agentPermissions[locale], "[#past-team-sessions]", /\n###* /),
      ),
    );
  }, 60_000);
});
