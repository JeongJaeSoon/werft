import {
  cn,
  DangerZone,
  PART_TITLE,
  PageHeadContext,
  PageSaysContext,
  SettingsSection,
  type SettingsSectionProps,
} from "@werft-ai/ui";
import { createContext, type ReactNode, useContext, useId } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { PartSections, usePart } from "../menu/parts.tsx";
import { LandOnHash } from "../routes/agent-detail/placement.tsx";
import { SECTIONS } from "../routes/workspace-settings.tsx";
import { Advanced } from "./advanced.tsx";

interface Slot {
  /** What an address calls it. */
  readonly id: string;
  /** Where the service has a better word than the slot's own. */
  readonly title?: MessageKey;
  readonly body: ReactNode;
}

export interface ConnectionPageProps {
  /** What stops the connection; its state stands on the page's head. */
  readonly status?: ReactNode;
  /** What is left to do, in order, before the connection works. */
  readonly steps?: ReactNode;
  /** For an MCP server, whose list of tools may be long: the account leads. */
  readonly appFirst?: boolean;
  /** What agents reach through it: channels, repositories, tools. */
  readonly target?: Slot | false | null;
  readonly features?: Slot | false | null;
  /** The app the connection is made with. */
  readonly app?: Slot | false | null;
  /** What an agent last did there. */
  readonly recent?: Slot | false | null;
  /** What is filled in once, while the connection works. */
  readonly advanced?:
    | (Slot & {
        readonly parts: readonly string[];
        readonly ids: readonly string[];
      })
    | false;
  /** `DangerZoneRow`s. */
  readonly danger?: Slot | false | null;
}

/** Every connection's sections, in the one order they stand in. */
const ORDER = [
  "target",
  "features",
  "app",
  "recent",
  "advanced",
  "danger",
] as const;

const TITLE = {
  target: "connection.channels",
  features: "connection.features",
  app: "connection.apps",
  recent: "connection.recent",
  advanced: "connection.advanced",
  danger: "workspace.danger",
} as const satisfies Record<(typeof ORDER)[number], MessageKey>;

const Named = createContext({ id: "", title: "", alone: false });

const PARTS =
  "flex min-w-0 flex-col gap-6 [&_h3]:font-medium [&_h3]:text-control";

/** What `status` stands in: no room while all it has is for a screen reader. */
export const CONNECTION_STATUS =
  "flex flex-col gap-3 not-has-[>:not(.sr-only)]:contents";

/** A section of one part. The page gives it its name. */
export function ConnectionSection(
  props: Omit<SettingsSectionProps, "id" | "tabIndex" | "title" | "titleAs">,
) {
  const { id, title } = useContext(Named);
  return (
    <SettingsSection
      id={id}
      title={title}
      tabIndex={-1}
      className="scroll-mt-4"
      {...props}
    />
  );
}

/** A section of several parts, each under a smaller name of its own. */
export function ConnectionParts({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { id, title, alone } = useContext(Named);
  const titleId = useId();
  return (
    // A landing place named for focus, not a region: a part may bear its name.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls
    <div
      role="group"
      id={id}
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn("scroll-mt-4 outline-none", PARTS)}
    >
      {/* As high as a SettingsSection's title, so every page's first name is. */}
      <div
        className={cn("-mb-3 grid min-h-6 content-center", alone && "sr-only")}
      >
        <h2 id={titleId} className={PART_TITLE}>
          {title}
        </h2>
      </div>
      {/* A part of the section's own name does not say it twice. */}
      <PageHeadContext.Provider value={null}>
        <PageSaysContext.Provider value={title}>
          {children}
        </PageSaysContext.Provider>
      </PageHeadContext.Provider>
    </div>
  );
}

/**
 * The page of one outside service: Slack, GitHub or an MCP server, a
 * workspace's or an agent's. A screen fills the slots; their order and their
 * names are the same for all of them.
 */
export function ConnectionPage({
  status,
  steps,
  appFirst = false,
  target,
  advanced,
  danger,
  ...slots
}: ConnectionPageProps) {
  const { t } = useI18n();
  const at = usePart();
  const all = { target, advanced, danger, ...slots };
  const order = appFirst
    ? (["app", ...ORDER.filter((name) => name !== "app")] as const)
    : ORDER;
  const shown = order.flatMap((name) => {
    const slot = all[name];
    if (!slot) return [];
    const title = t(slot.title ?? TITLE[name]);
    return [{ name, id: slot.id, title, body: slot.body }];
  });
  return (
    <div className={SECTIONS}>
      <LandOnHash />
      {status}
      {/* On the first of a page's parts; hidden on the others, not lost. */}
      {steps ? (
        <div hidden={at !== null && at.part !== at.parts[0]}>{steps}</div>
      ) : null}
      <PartSections
        sections={shown.map(({ name, id, title, body }) => [
          id,
          name === "danger" ? (
            <DangerZone
              key={id}
              id={id}
              tabIndex={-1}
              className="scroll-mt-4 outline-none"
              title={title}
            >
              {body}
            </DangerZone>
          ) : name === "advanced" && advanced ? (
            <Advanced
              key={id}
              id={id}
              parts={advanced.parts}
              ids={advanced.ids}
            >
              <div className={PARTS}>{body}</div>
            </Advanced>
          ) : (
            <Named.Provider
              key={id}
              value={{ id, title, alone: shown.length === 1 }}
            >
              {body}
            </Named.Provider>
          ),
        ])}
      />
    </div>
  );
}
