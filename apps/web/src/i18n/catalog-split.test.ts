import { describe, expect, test } from "bun:test";
import { agentAdminsEn, agentAdminsJa, agentAdminsKo } from "./agent-admins.ts";
import { agentListEn, agentListJa, agentListKo } from "./agent-list.ts";
import { agentNewEn, agentNewJa, agentNewKo } from "./agent-new.ts";
import {
  agentOverviewEn,
  agentOverviewJa,
  agentOverviewKo,
} from "./agent-overview.ts";
import {
  agentPackagesEn,
  agentPackagesJa,
  agentPackagesKo,
} from "./agent-packages.ts";
import {
  agentSettingsEn,
  agentSettingsJa,
  agentSettingsKo,
} from "./agent-settings.ts";
import {
  agentSettingsHistoryEn,
  agentSettingsHistoryJa,
  agentSettingsHistoryKo,
} from "./agent-settings-history.ts";
import { agentSkillsEn, agentSkillsJa, agentSkillsKo } from "./agent-skills.ts";
import {
  skillLibraryEn,
  skillLibraryJa,
  skillLibraryKo,
} from "./skill-library.ts";
import {
  skillRepositoriesEn,
  skillRepositoriesJa,
  skillRepositoriesKo,
} from "./skill-repositories.ts";
import {
  skillRepositoryEn,
  skillRepositoryJa,
  skillRepositoryKo,
} from "./skill-repository.ts";
import {
  skillRepositorySkillsEn,
  skillRepositorySkillsJa,
  skillRepositorySkillsKo,
} from "./skill-repository-skills.ts";
import { skillReviewEn, skillReviewJa, skillReviewKo } from "./skill-review.ts";
import snapshot from "./skills-agents-catalog.snapshot.json";

const parts = {
  ko: [
    skillLibraryKo,
    skillRepositoriesKo,
    skillRepositoryKo,
    skillRepositorySkillsKo,
    skillReviewKo,
    agentSkillsKo,
    agentListKo,
    agentNewKo,
    agentSettingsKo,
    agentSettingsHistoryKo,
    agentPackagesKo,
    agentOverviewKo,
    agentAdminsKo,
  ],
  en: [
    skillLibraryEn,
    skillRepositoriesEn,
    skillRepositoryEn,
    skillRepositorySkillsEn,
    skillReviewEn,
    agentSkillsEn,
    agentListEn,
    agentNewEn,
    agentSettingsEn,
    agentSettingsHistoryEn,
    agentPackagesEn,
    agentOverviewEn,
    agentAdminsEn,
  ],
  ja: [
    skillLibraryJa,
    skillRepositoriesJa,
    skillRepositoryJa,
    skillRepositorySkillsJa,
    skillReviewJa,
    agentSkillsJa,
    agentListJa,
    agentNewJa,
    agentSettingsJa,
    agentSettingsHistoryJa,
    agentPackagesJa,
    agentOverviewJa,
    agentAdminsJa,
  ],
} as const;

// The skills and agents catalogs once lived in two files; the snapshot holds
// their (key, value) pairs from before the split, so a moved sentence or a
// dropped key shows up here.
describe("skills and agents catalogs after the split", () => {
  test.each(["ko", "en", "ja"] as const)(
    "%s keeps every key and value from before the split",
    (locale) => {
      const merged: Record<string, string> = {};
      let total = 0;
      for (const part of parts[locale]) {
        total += Object.keys(part).length;
        Object.assign(merged, part);
      }
      expect(Object.keys(snapshot[locale])).toHaveLength(817);
      expect(total).toBe(817);
      expect(merged).toEqual(snapshot[locale]);
    },
  );
});
