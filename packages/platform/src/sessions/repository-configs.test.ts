import { expect, test } from "bun:test";
import {
  attachCatalog,
  attachmentContext,
} from "../testing/repository-attachment-fakes.ts";
import { attachedConfigKeys } from "./repository-configs.ts";

test("an agent's connected repositories and a legacy null list alone never supply commands", () => {
  for (const attachedRepositoryIds of [[], null]) {
    const context = attachmentContext({
      repositoryId: null,
      attachedRepositoryIds,
    });
    expect(attachedConfigKeys(attachCatalog, context, [])).toEqual([]);
  }
  expect(
    attachedConfigKeys(attachCatalog, attachmentContext({ agent: null }), []),
  ).toEqual([]);
  const disabled = attachmentContext();
  disabled.policy.enabledAtStart = false;
  expect(attachedConfigKeys(attachCatalog, disabled, [])).toEqual([]);
});

test("catalog branches follow the session's own repository and then successful fetch order", () => {
  const context = attachmentContext({
    repository: {
      url: "https://github.com/acme/app.git",
      branch: "session-branch",
    },
    attachedRepositoryIds: ["docs", "tools", "secret", "app"],
  });
  expect(
    attachedConfigKeys(attachCatalog, context, [
      { repositoryId: "tools", status: "attached" },
      { repositoryId: "docs", status: "attached" },
    ]),
  ).toEqual([
    { workspaceId: "owner-a", repositoryId: "app", branch: "main" },
    { workspaceId: "owner-a", repositoryId: "tools", branch: "main" },
    { workspaceId: "owner-a", repositoryId: "docs", branch: "trunk" },
  ]);
});

test("revoked, pending and failed repositories cannot supply configuration", () => {
  const context = attachmentContext({
    attachedRepositoryIds: ["tools", "docs"],
  });
  context.policy = { ...context.policy, currentRepositories: ["tools"] };
  for (const status of ["pending", "failed"] as const) {
    expect(
      attachedConfigKeys(attachCatalog, context, [
        { repositoryId: "tools", status },
        { repositoryId: "docs", status: "attached" },
      ]),
    ).toEqual([]);
  }
});
