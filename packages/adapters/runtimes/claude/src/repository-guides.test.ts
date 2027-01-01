import { expect, test } from "bun:test";
import type { RepositoryGuide } from "@werft-ai/runtime-core";

import { guideTexts } from "./repository-guides.ts";

const guide = (
  name: string,
  skills: RepositoryGuide["skills"],
  skillsLeftOut: RepositoryGuide["skillsLeftOut"] = [],
): RepositoryGuide => ({
  repositoryId: name,
  name,
  commit: crypto.randomUUID().replaceAll("-", ""),
  own: false,
  instructions: null,
  skills,
  skillsLeftOut,
});
const skill = (repository: string, name: string, description: string | null) =>
  ({
    name,
    description,
    path: `/guides/${repository}/${name}/SKILL.md`,
  }) as const;

const PEOPLE_ONLY =
  "Only for when a person asks for it by its name, never on your own:";

test("a skill only a person calls is listed apart from those to use unasked", () => {
  const { skills = "" } = guideTexts([
    guide("acme/web", [
      skill("web", "deploy", null),
      skill("web", "add-page", "Adds a page"),
    ]),
  ]);
  const [unasked, people] = skills.split(PEOPLE_ONLY);
  expect(unasked).toContain(
    "- add-page: Adds a page (/guides/web/add-page/SKILL.md)",
  );
  expect(unasked).not.toContain("deploy");
  expect(people).toBe("\n- deploy (/guides/web/deploy/SKILL.md)");
});

test("two repositories' skills of one name are each under their own repository", () => {
  const { skills = "" } = guideTexts([
    guide("acme/web", [skill("web", "deploy", "Ships the web")]),
    guide("acme/api", [skill("api", "deploy", "Ships the api")]),
  ]);
  const [, web, api] = skills.split("Skills of ");
  expect(web).toStartWith("acme/web ");
  expect(web).toContain(
    "- deploy: Ships the web (/guides/web/deploy/SKILL.md)",
  );
  expect(api).toStartWith("acme/api ");
  expect(api).toContain(
    "- deploy: Ships the api (/guides/api/deploy/SKILL.md)",
  );
});
