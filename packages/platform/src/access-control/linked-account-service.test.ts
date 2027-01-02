import { describe, expect, test } from "bun:test";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { createLinkedAccountService } from "./linked-account-service.ts";
import { callerFor, createAuthorizationPolicy } from "./policy.ts";
import type {
  LinkAccountResult,
  LinkedAccountRecord,
  LinkedAccountStore,
} from "./ports/linked-account-store.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const PERSON = "019a0000-0000-7000-8000-0000000000a1";
const KEY = "019a0000-0000-7000-8000-0000000000c1";
const LINK = "019a0000-0000-7000-8000-0000000000d1";

const record: LinkedAccountRecord = {
  id: LINK,
  workspaceId: WORKSPACE,
  userId: PERSON,
  provider: "slack",
  externalTenant: "T0TEAM",
  externalUserId: "U0USER",
  externalTenantName: "Acme",
  externalUserName: null,
  status: "active",
  verifiedAt: new Date("2026-10-11T00:00:00Z"),
  revision: 1,
};

function serviceWith(
  overrides: Partial<LinkedAccountStore> = {},
  changed?: (workspaceId: string, userId: string) => Promise<void>,
) {
  const calls: unknown[] = [];
  const store: LinkedAccountStore = {
    installedSlackTeams: async () => ["T0TEAM"],
    noticeSlackTeam: async () => null,
    link: async (input) => {
      calls.push(input);
      return { outcome: "linked", account: record, receiptId: LINK };
    },
    unlink: async (input) => {
      calls.push(input);
      return { outcome: "unlinked", receiptId: LINK };
    },
    list: async (workspaceId, userId, limit) => {
      calls.push({ workspaceId, userId, limit });
      return [record];
    },
    resolveLinkedSubject: async () => ({ status: "unlinked" }),
    markStale: async () => ({ outcome: "not_found" }),
    ...overrides,
  };
  return {
    service: createLinkedAccountService({
      authorization: createAuthorizationPolicy(),
      store,
      ...(changed === undefined ? {} : { changed }),
    }),
    calls,
  };
}

const asPerson = (role: "owner" | "member" = "member") =>
  callerFor(
    {
      kind: "user",
      id: PERSON,
      workspace_id: WORKSPACE,
      role,
      scopes: ["sessions:read"],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const asPersonalKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: KEY,
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: PERSON },
  );

describe("linking a Slack account", () => {
  test("owners and members link their own account; keys cannot, not even personal ones", async () => {
    const { service } = serviceWith();
    for (const role of ["owner", "member"] as const) {
      expect(await service.beginSlackLink(asPerson(role))).toEqual({
        userId: PERSON,
        teams: ["T0TEAM"],
      });
    }
    await expect(service.beginSlackLink(asPersonalKey())).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
    await expect(service.personFor(asPersonalKey())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  test("a workspace with no verified Slack install is refused before Slack is shown", async () => {
    const { service } = serviceWith({ installedSlackTeams: async () => [] });
    await expect(service.beginSlackLink(asPerson())).rejects.toMatchObject({
      code: "SLACK_NOT_INSTALLED",
    });
  });

  test("links the verified account to the caller, never to a person named elsewhere", async () => {
    const { service, calls } = serviceWith();
    expect(
      await service.linkSlackAccount(asPerson(), {
        teamId: "T0TEAM",
        userId: "U0USER",
        teamName: "Acme",
        userName: null,
      }),
    ).toEqual({
      linked_account: {
        id: LINK,
        user_id: PERSON,
        provider: "slack",
        external_tenant: "T0TEAM",
        external_user_id: "U0USER",
        external_tenant_name: "Acme",
        external_user_name: null,
        status: "active",
        verified_at: "2026-10-11T00:00:00.000Z",
        revision: 1,
        expires_at: null,
      },
      receipt_id: LINK,
    });
    expect(calls).toMatchObject([
      {
        workspaceId: WORKSPACE,
        userId: PERSON,
        account: {
          provider: "slack",
          externalTenant: "T0TEAM",
          externalUserId: "U0USER",
        },
        names: { externalTenantName: "Acme", externalUserName: null },
      },
    ]);
  });

  test("each refusal from the store has its own code and guidance", async () => {
    const cases: [LinkAccountResult, string, RegExp][] = [
      [{ outcome: "not_installed" }, "SLACK_NOT_INSTALLED", /설치/],
      [
        { outcome: "team_mismatch", workspaceName: "Acme" },
        "LINK_TEAM_MISMATCH",
        /Acme 워크스페이스/,
      ],
      [{ outcome: "taken" }, "LINK_TAKEN", /다른 사용자/],
      [{ outcome: "exists" }, "LINK_EXISTS", /이미 연결/],
      [{ outcome: "actor_inactive" }, "FORBIDDEN", /no longer a member/],
    ];
    for (const [result, code, message] of cases) {
      const { service } = serviceWith({ link: async () => result });
      const refusal = service.linkSlackAccount(asPerson(), {
        teamId: "T0TEAM",
        userId: "U0USER",
        teamName: null,
        userName: null,
      });
      await expect(refusal).rejects.toMatchObject({ code });
      await expect(refusal).rejects.toThrow(message);
    }
  });
});

describe("listing and unlinking", () => {
  test("lists only the caller's own links", async () => {
    const { service, calls } = serviceWith();
    expect((await service.listLinkedAccounts(asPerson())).items).toHaveLength(
      1,
    );
    expect(calls).toEqual([
      { workspaceId: WORKSPACE, userId: PERSON, limit: 50 },
    ]);
  });

  test("whose accounts changed is told once they have, and not when nothing did", async () => {
    const told: string[][] = [];
    const changed = async (...at: [string, string]) => {
      told.push(at);
    };
    const { service } = serviceWith({}, changed);
    await service.linkSlackAccount(asPerson(), {
      teamId: "T0TEAM",
      userId: "U0USER",
      teamName: null,
      userName: null,
    });
    await service.linkGitHubAccount(asPerson(), { id: "1", login: "octo" });
    await service.unlinkAccount(asPerson(), LINK);
    expect(told).toEqual(Array(3).fill([WORKSPACE, PERSON]));
    const refusing = serviceWith(
      { unlink: async () => ({ outcome: "not_found" }) },
      changed,
    );
    await expect(
      refusing.service.unlinkAccount(asPerson(), LINK),
    ).rejects.toThrow();
    expect(told).toHaveLength(3);
  });

  test("unlinks the caller's link, and a link that is not theirs does not exist", async () => {
    const { service, calls } = serviceWith();
    expect(await service.unlinkAccount(asPerson(), LINK)).toEqual({
      receipt_id: LINK,
      receipt_status: "succeeded",
    });
    expect(calls).toMatchObject([
      { workspaceId: WORKSPACE, userId: PERSON, linkedAccountId: LINK },
    ]);
    const { service: missing } = serviceWith({
      unlink: async () => ({ outcome: "not_found" }),
    });
    await expect(missing.unlinkAccount(asPerson(), LINK)).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    await expect(
      service.unlinkAccount(asPersonalKey(), LINK),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();
  const error = (code: string, message: string, status: number) => ({
    code,
    message,
    status,
    retry: undefined,
    details: null,
  });
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const LINKED = { linked_account: LINK, receipt_id: RECEIPT };
  // A kind outside every result type, and names every object inherits.
  const ODD = ["mystery", "toString", "constructor", "__proto__"];

  type Row = ["slack" | "github", Record<string, unknown>, unknown];
  const ROWS: Row[] = [
    [
      "slack",
      { outcome: "linked", account: record, receiptId: RECEIPT },
      LINKED,
    ],
    [
      "slack",
      { outcome: "not_installed" },
      error(
        "SLACK_NOT_INSTALLED",
        "이 워크스페이스에는 아직 Slack이 설치되지 않았습니다. 오너에게 문의하세요",
        409,
      ),
    ],
    [
      "slack",
      { outcome: "team_mismatch", workspaceName: "Acme" },
      {
        ...error(
          "LINK_TEAM_MISMATCH",
          "이 Slack 워크스페이스는 연결된 곳이 아닙니다. Acme 워크스페이스 계정으로 다시 시도하세요",
          409,
        ),
        details: { workspace_name: "Acme" },
      },
    ],
    [
      "slack",
      { outcome: "taken" },
      error(
        "LINK_TAKEN",
        "이 Slack 계정은 다른 사용자에게 연결돼 있습니다. 오너에게 문의하세요",
        409,
      ),
    ],
    [
      "slack",
      { outcome: "exists" },
      error(
        "LINK_EXISTS",
        "이미 연결된 Slack 계정이 있습니다. 해제한 뒤 다시 연결하세요",
        409,
      ),
    ],
    ["slack", { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => ["slack", { outcome }, INACTIVE]),
    [
      "github",
      { outcome: "linked", account: record, receiptId: RECEIPT },
      LINKED,
    ],
    ["github", { outcome: "not_installed" }, INACTIVE],
    ["github", { outcome: "team_mismatch", workspaceName: "Acme" }, INACTIVE],
    [
      "github",
      { outcome: "taken" },
      error(
        "LINK_TAKEN",
        "이 GitHub 계정은 다른 사용자에게 연결돼 있습니다. 오너에게 문의하세요",
        409,
      ),
    ],
    [
      "github",
      { outcome: "exists" },
      error(
        "LINK_EXISTS",
        "이미 연결된 GitHub 계정이 있습니다. 해제한 뒤 다시 연결하세요",
        409,
      ),
    ],
    ["github", { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => ["github", { outcome }, INACTIVE]),
  ];

  for (const [provider, result, expected] of ROWS) {
    test(`${provider} link → ${result.outcome}`, async () => {
      const { service } = serviceWith({
        link: async () => result as LinkAccountResult,
      });
      let seen: unknown;
      try {
        const answer =
          provider === "slack"
            ? await service.linkSlackAccount(asPerson(), {
                teamId: "T0TEAM",
                userId: "U0USER",
                teamName: null,
                userName: null,
              })
            : await service.linkGitHubAccount(asPerson(), {
                id: "583231",
                login: "octocat",
              });
        seen = {
          linked_account: answer.linked_account.id,
          receipt_id: answer.receipt_id,
        };
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) throw thrown;
        seen = {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      expect(seen).toEqual(expected);
    });
  }
});
