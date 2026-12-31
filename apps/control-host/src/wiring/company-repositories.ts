import type { ApiRouter } from "../api/app.ts";
import { registerSkillRepositoryRoutes } from "../api/routes/extensions/skills/skill-repositories.ts";
import { registerSkillRoutes } from "../api/routes/extensions/skills/skills.ts";
import { registerMaskingRuleRoutes } from "../api/routes/secrets/masking-rules.ts";
import { githubPushed } from "./github-pushed.ts";
import { wireMaskingRules } from "./masking-rules.ts";
import { wireSkills } from "./skills.ts";

/** What a company keeps in repositories of its own: skills and masking rules. */
export function wireCompanyRepositories(
  deps: Parameters<typeof wireSkills>[0],
) {
  const { skills, skillRepositories, reader } = wireSkills(deps);
  const maskingRules = wireMaskingRules({
    ...deps,
    apps: deps.appStore,
    github: reader,
  });
  return {
    skillUploads: skills !== undefined,
    pushed: githubPushed(maskingRules, skillRepositories, deps.logger),
    register(router: ApiRouter) {
      registerMaskingRuleRoutes(router, maskingRules.service);
      if (skills !== undefined) registerSkillRoutes(router, skills);
      if (skillRepositories !== undefined) {
        registerSkillRepositoryRoutes(router, skillRepositories);
      }
    },
  };
}
