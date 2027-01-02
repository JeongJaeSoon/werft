import {
  PART_SCREENS,
  type PartScreen,
  partsOf,
} from "../../apps/web/src/menu/parts.tsx";

const PATHS: Record<PartScreen, string> = {
  achievementRules: "/achievements/rules",
  slack: "/settings/workspace/integrations/slack",
  github: "/settings/workspace/integrations/github",
  limits: "/settings/workspace/limits",
  account: "/account",
};

/** Each part's section that a workspace with nothing set up has too. */
const ALWAYS = /^(slack-features|slack-advanced|github-features|programs)$/;

/** These screens, one that shows a part at a time as each of its parts. */
export const inParts = (paths: readonly string[]): string[] =>
  paths.flatMap((path) => {
    const screen = PART_SCREENS.find((one) => PATHS[one] === path);
    if (screen === undefined) return [path];
    return partsOf(screen).map(({ sections }) => {
      const at = sections.find(({ id }) => ALWAYS.test(id)) ?? sections[0];
      return `${path}#${at?.id}`;
    });
  });
