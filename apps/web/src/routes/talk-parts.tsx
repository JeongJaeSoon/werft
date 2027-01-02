import { Link, SlackMark, usePhonePlaces } from "@werft-ai/ui";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n.tsx";

// What the head of every conversation with an agent is made of.

/** The `LinkTabs` of a `TalkHead`, which draws the line under them. */
export const HEAD_TABS =
  "my-0 min-w-0 py-0 max-md:mx-0 [&>ul]:border-b-0 max-md:[&>ul]:px-0";

/** That the reader alone sees it, where no tab over it says so. */
export function OnlyMe() {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-none items-center gap-1 whitespace-nowrap text-description text-muted-foreground">
      <Lock aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
      {t("dm.talk.mine")}
    </span>
  );
}

/** Under the name on a phone's line on top: how it stands, and who sees it. */
export function UnderPhoneName({ children }: { readonly children: ReactNode }) {
  const place = usePhonePlaces()?.under;
  return place ? createPortal(children, place) : null;
}

/** Over a thread's first words: where in Slack they stand. */
export function ThreadInSlack({
  url,
  children,
}: {
  /** Null where Slack has the words no more, or gives no link. */
  readonly url: string | null;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const words = (
    <>
      <SlackMark />
      {children}
    </>
  );
  const look =
    "mb-4 inline-flex w-fit items-center gap-2 font-normal text-description text-muted-foreground";
  return url === null ? (
    <span className={look}>{words}</span>
  ) : (
    <Link
      href={url}
      target="_blank"
      newTabLabel={t("dm.newTab")}
      className={look}
    >
      {words}
    </Link>
  );
}
