import { Link, useRouterState } from "@tanstack/react-router";
import {
  APP_NAV_BESIDE,
  AppNavItem,
  cn,
  MenuItem,
  PageSaysContext,
  PhoneMenu,
  PhoneMenuRow,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useMediaQuery,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { PLACED_SETTINGS } from "./setting-places.ts";

interface Section {
  readonly id: string;
  readonly label: MessageKey;
  /** What inside it an address can name, but for the settings' own rows. */
  readonly within?: readonly string[];
}

interface Part {
  readonly name: MessageKey;
  /** The first is the address the part is opened by. */
  readonly sections: readonly Section[];
}

/**
 * The screens kept in parts: too long to be read at once, so the menu lists
 * their parts under the screen's row and the page shows one of them.
 */
const PARTS = {
  achievementRules: [
    {
      name: "part.judging",
      sections: [
        { id: "achievement-judge", label: "achievementRules.judge.title" },
      ],
    },
    {
      name: "part.kinds",
      sections: [
        {
          id: "achievement-categories",
          label: "achievementRules.category.title",
        },
        { id: "achievement-types", label: "achievementRules.type.title" },
      ],
    },
    {
      name: "achievementRules.rules.title",
      sections: [
        { id: "achievement-rules", label: "achievementRules.rules.title" },
      ],
    },
  ],
  slack: [
    {
      name: "part.slackUse",
      sections: [
        {
          id: "slack-channels",
          label: "connection.channels",
          within: ["slack-reading", "slack-shared"],
        },
        {
          id: "slack-features",
          label: "connection.features",
          within: ["slack-system-notices"],
        },
      ],
    },
    {
      name: "part.apps",
      sections: [
        {
          id: "slack-app",
          label: "connection.apps",
          within: [
            "slack-apps",
            "slack-system",
            "slack-token",
            "slack-addresses",
          ],
        },
        {
          id: "slack-advanced",
          label: "connection.advanced",
          // There without the apps' section too, before the first app.
          within: ["slack-token", "slack-addresses"],
        },
        { id: "slack-danger", label: "workspace.danger" },
      ],
    },
  ],
  github: [
    {
      name: "part.githubUse",
      sections: [
        {
          id: "github-access",
          label: "connection.repositories",
          within: ["github-installations", "github-repositories"],
        },
        {
          id: "github-features",
          label: "connection.features",
          within: ["github_ceiling", "github-user-link"],
        },
      ],
    },
    {
      name: "part.apps",
      sections: [
        { id: "github-app", label: "connection.apps", within: ["github-apps"] },
        { id: "github-advanced", label: "connection.advanced" },
        { id: "github-danger", label: "workspace.danger" },
      ],
    },
  ],
  limits: [
    {
      name: "limits.section.cost",
      sections: [{ id: "cost", label: "limits.section.cost" }],
    },
    {
      name: "limits.section.keep",
      sections: [{ id: "keep", label: "limits.section.keep" }],
    },
    {
      name: "part.isolation",
      sections: [
        { id: "isolation", label: "session.isolation.title" },
        { id: "isolation-checks", label: "isolationChecks.title" },
        { id: "programs", label: "menu.runtimePackages" },
      ],
    },
    {
      name: "connection.advanced",
      sections: [{ id: "advanced", label: "connection.advanced" }],
    },
  ],
  account: [
    {
      name: "part.details",
      sections: [
        { id: "preferences", label: "menu.preferences" },
        { id: "profile", label: "preferences.account" },
      ],
    },
    {
      name: "part.signIn",
      sections: [
        { id: "linked-accounts", label: "menu.linkedAccounts" },
        { id: "login-methods", label: "menu.loginMethods" },
        { id: "login-sessions", label: "menu.loginSessions" },
      ],
    },
    {
      name: "part.keys",
      sections: [
        { id: "api-keys", label: "menu.personalKeys" },
        { id: "agent-keys", label: "apiKeys.agentTitle" },
      ],
    },
  ],
} as const satisfies Record<string, readonly Part[]>;

export type PartScreen = keyof typeof PARTS;

const PATHS = {
  achievementRules: "/achievements/rules",
  slack: "/settings/workspace/integrations/slack",
  github: "/settings/workspace/integrations/github",
  limits: "/settings/workspace/limits",
  account: "/account",
} as const satisfies Record<PartScreen, string>;

export const PART_SCREENS = Object.keys(PARTS) as readonly PartScreen[];

const screenAt = (pathname: string): PartScreen | undefined =>
  PART_SCREENS.find((screen) => PATHS[screen] === pathname.replace(/\/$/, ""));

export const partsOf = (screen: PartScreen): readonly Part[] => PARTS[screen];
export const keepsParts = (screen: string): screen is PartScreen =>
  screen in PARTS;

/** The part that holds what the address names: a section, or what is in one. */
function partAt(
  screen: PartScreen,
  parts: readonly Part[],
  hash: string,
): Part | undefined {
  const row = PLACED_SETTINGS.find(
    (one) =>
      one.screen === screen && (one.id === hash || one.section.id === hash),
  );
  const named = row && !row.advanced ? row.section.id : hash;
  return parts.find(({ sections }) =>
    sections.some(
      ({ id, label, within = [] }) =>
        (row?.advanced && label === "connection.advanced") ||
        id === named ||
        within.includes(named),
    ),
  );
}

interface Shown {
  /** The sections the page on show has; undefined until it says. */
  readonly ids: readonly string[] | undefined;
  readonly say: (ids: readonly string[] | undefined) => void;
}
const ShownContext = createContext<Shown>({ ids: undefined, say: () => {} });

/** Holds which sections the page has, for the menu beside it. */
export function PartsProvider({ children }: { readonly children: ReactNode }) {
  const [ids, say] = useState<readonly string[]>();
  return (
    <ShownContext.Provider value={{ ids, say }}>
      {children}
    </ShownContext.Provider>
  );
}

/**
 * The screen on show, if it is kept in parts, and which of them the address
 * names. A page that has the sections of one part alone, such as a service
 * not connected yet, is not split.
 */
export function usePart() {
  const screen = useRouterState({
    select: (state) => screenAt(state.location.pathname),
  });
  const hash = useRouterState({ select: (state) => state.location.hash });
  const beside = useMediaQuery(APP_NAV_BESIDE, true);
  const { ids } = useContext(ShownContext);
  if (!screen) return null;
  const parts = partsOf(screen)
    .map((part) => ({
      ...part,
      sections: part.sections.filter(({ id }) => !ids || ids.includes(id)),
    }))
    .filter(({ sections }) => sections.length > 0);
  const [first] = parts;
  if (!first || parts.length < 2) return null;
  const named = partAt(screen, parts, hash);
  const part = named ?? first;
  const phoneList = !beside && parts.length > 2;
  return {
    screen,
    parts,
    part,
    /** The address is the part's own: the page opens at its top. */
    atTop: part.sections[0]?.id === hash,
    /** On a phone the screen's own address is the list of its parts. */
    list: phoneList && !named,
    /** On a phone two parts need no list: each leads to the other. */
    other:
      !beside && parts.length === 2
        ? parts.find((one) => one !== part)
        : undefined,
    /** A phone's way back leads to the screen's own address first. */
    back: phoneList ? named !== undefined : part !== first,
  };
}

/** The part an address names, for what moves with the page on show. */
export function partNamed({
  pathname,
  hash,
}: {
  readonly pathname: string;
  readonly hash: string;
}): string {
  const screen = screenAt(pathname);
  return (screen && partAt(screen, PARTS[screen], hash)?.name) ?? "";
}

/** What a page's title says in place of the screen's name: the part's. */
export function usePartTitle(): string | undefined {
  const { t } = useI18n();
  const at = usePart();
  // The rules' title stands over the tabs they share with the achievements.
  return at && !at.list && at.screen !== "achievementRules"
    ? t(at.part.name)
    : undefined;
}

/**
 * A page's sections, each with its id. Of a page kept in parts only the open
 * part's are seen; the others stay mounted, so nothing typed there is lost.
 */
export function PartSections({
  sections,
}: {
  readonly sections: readonly (readonly [id: string, body: ReactNode])[];
}) {
  const { say } = useContext(ShownContext);
  const above = useContext(PageSaysContext);
  const says = usePartTitle() ?? above;
  const ids = sections.map(([id]) => id).join(" ");
  useLayoutEffect(() => {
    say(ids.split(" "));
    return () => say(undefined);
  }, [ids, say]);
  const at = usePart();
  const seen = (id: string) =>
    !at || (!at.list && at.part.sections.some((one) => one.id === id));
  return (
    <>
      {at?.list ? (
        <PhoneMenu>
          {at.parts.map((part) => (
            <PartRow key={part.name} part={part} />
          ))}
        </PhoneMenu>
      ) : null}
      <PageSaysContext.Provider value={says}>
        {sections.map(([id, body]) => (
          <div
            key={id}
            hidden={!seen(id)}
            className={seen(id) ? "contents" : undefined}
          >
            {body}
          </div>
        ))}
      </PageSaysContext.Provider>
      {at?.other ? (
        <PhoneMenu>
          <PartRow part={at.other} />
        </PhoneMenu>
      ) : null}
    </>
  );
}

const partLink = (part: Part) =>
  ({
    to: ".",
    search: true,
    hash: part.sections[0]?.id ?? "",
    hashScrollIntoView: false,
  }) as const;

function PartRow({ part }: { readonly part: Part }) {
  const { t } = useI18n();
  return (
    <li>
      <PhoneMenuRow
        asChild={true}
        title={t(part.name)}
        description={
          part.sections.length > 1
            ? part.sections.map(({ label }) => t(label)).join(" · ")
            : undefined
        }
        chevron={true}
      >
        <Link {...partLink(part)} />
      </PhoneMenuRow>
    </li>
  );
}

/** Says that a row holds more: it leads there, or points down while open. */
export function Holds({ open = false }: { readonly open?: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn(
        "size-3.5 stroke-[1.5] text-subtle-foreground",
        open && "rotate-90",
      )}
    />
  );
}

/**
 * Folded, the menu has no room for the rows under a row: its icon opens them
 * beside it, by name.
 */
export function PartFlyout({
  screen,
  name,
  icon,
  further,
  className,
}: {
  readonly screen: PartScreen;
  readonly name: string;
  readonly icon: ReactNode;
  /** A page further in than the parts is on show. */
  readonly further: boolean;
  readonly className?: string | undefined;
}) {
  const { t } = useI18n();
  const at = usePart();
  const [open, setOpen] = useState(false);
  const here = at?.screen === screen;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <AppNavItem icon={icon} current={here || further} className={className}>
          {name}
        </AppNavItem>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={12}
        aria-label={name}
        className="w-56 rounded-menu p-1"
      >
        <p className="m-0 px-2 py-1.5 text-caption text-muted-foreground">
          {name}
        </p>
        {partsOf(screen).map((part) => (
          <MenuItem
            key={part.name}
            asChild
            className="aria-[current=page]:bg-sidebar-selected aria-[current=page]:font-medium aria-[current=page]:text-sidebar-selected-text"
          >
            <Link
              {...partLink(part)}
              to={PATHS[screen]}
              activeOptions={{ exact: true, includeHash: true }}
              aria-current={
                here && at.part.name === part.name ? "page" : undefined
              }
              onClick={() => setOpen(false)}
            >
              {t(part.name)}
            </Link>
          </MenuItem>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** The parts of the screen on show, as rows of the menu. */
export function PartRows({
  screen,
  icons,
  className,
}: {
  readonly screen: PartScreen;
  readonly icons?: readonly ReactNode[];
  readonly className?: string;
}) {
  const { t } = useI18n();
  const at = usePart();
  if (at?.screen !== screen) return null;
  return at.parts.map((part, index) => (
    <AppNavItem
      key={part.name}
      icon={icons?.[index]}
      className={cn("flex-none", className)}
      asChild
    >
      <Link
        {...partLink(part)}
        activeOptions={{ exact: true, includeHash: true }}
        aria-current={part === at.part ? "page" : undefined}
      >
        {t(part.name)}
      </Link>
    </AppNavItem>
  ));
}
