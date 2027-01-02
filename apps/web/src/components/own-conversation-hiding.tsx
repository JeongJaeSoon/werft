import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { DmHiddenTopic } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Button,
  Code,
  CopyButton,
  cn,
  formatTableDateTime,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { bookedWords, hidingQuery } from "./hidden-conversation.tsx";

/** The address of a person's own 1:1, or of a thread in it. */
export const topicLink = (agentId: string, topicId: string) =>
  `${window.location.origin}/dm/${agentId}?topic=${topicId}`;

/** The address of an agent's talk with its team. */
export const teamTalkLink = (agentId: string, topicId: string) =>
  `${window.location.origin}/dm/${agentId}?tab=team&topic=${topicId}`;

/** The address of a session, which opens it where it is talked in. */
export const sessionLink = (sessionId: string) =>
  `${window.location.origin}/sessions/${sessionId}`;

/** Copies a talk's address, which an owner who does not see it finds it by. */
export function CopyTopicLink({
  link,
  className = "text-caption",
}: {
  readonly link: string;
  readonly className?: string;
}) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <CopyButton
        variant="link"
        size="sm"
        className={cn("h-auto p-0", className)}
        icon="none"
        label={t("hiddenConversations.copyLink")}
        copiedLabel={t("agent.card.copied")}
        value={link}
        onResult={(copied) => setFailed(!copied)}
      />
      {failed ? (
        <RefusalNote>{t("hiddenConversations.copyLinkFailed")}</RefusalNote>
      ) : null}
    </>
  );
}

const RESTORED_BY = {
  person: "hiddenConversations.gone.person",
  owner: "hiddenConversations.gone.owner",
  primary_owner: "hiddenConversations.gone.primaryOwner",
} as const;

/** In place of a hidden session, for whoever could see it. */
export function HiddenSession({
  sessionId,
  notFound,
}: {
  readonly sessionId: string;
  /** Drawn when the API no longer says it is hidden. */
  readonly notFound: ReactNode;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const read = useQuery(hidingQuery(client, sessionId));
  const hidden = read.data?.hidden;
  if (!hidden) return read.isPending ? null : notFound;
  const { id, restored_by, deletion, delete_after: booked } = hidden;
  const more = [
    booked
      ? bookedWords(t, hidden, false)
      : deletion || restored_by === "you"
        ? ""
        : t(RESTORED_BY[restored_by]),
    hidden.in_slack ? t("hiddenConversations.gone.slack") : "",
  ].filter(Boolean);
  return (
    <Page
      title={t(
        deletion
          ? "hiddenConversations.gone.deletedTitle"
          : booked
            ? hidden.unused
              ? "hiddenConversations.gone.bookedUnusedTitle"
              : "hiddenConversations.gone.bookedTitle"
            : "hiddenConversations.gone.title",
      )}
      // The shell's own trail goes with a session it cannot read.
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <Link to="/my-sessions">{t("menu.mySessions")}</Link>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    >
      <div className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <Text>
            {deletion
              ? t("hiddenConversations.gone.deletedBody")
              : booked
                ? t("hiddenConversations.booked", {
                    at: formatTableDateTime(booked, locale, {
                      now: Date.now(),
                    }),
                  })
                : t("hiddenConversations.gone.body")}
          </Text>
          {more.length > 0 ? <Text variant="sub">{more.join(" ")}</Text> : null}
        </div>
        {deletion ? null : (
          <Code title={sessionId}>{shortSessionId(sessionId)}</Code>
        )}
        <Button asChild variant="outline" className="mt-2">
          {id && !deletion ? (
            <Link to="/sessions/hidden/$id" params={{ id }}>
              {t("hiddenConversations.gone.open")}
            </Link>
          ) : (
            <Link to="/my-sessions">{t("menu.mySessions")}</Link>
          )}
        </Button>
      </div>
    </Page>
  );
}

/** Where a hidden topic was in the person's own DM, who brings it back. */
export function HiddenTopicText({
  link,
  deletion,
  in_slack,
}: Pick<DmHiddenTopic, "deletion" | "in_slack"> & {
  readonly link: string;
}) {
  const { t } = useI18n();
  return (
    <Text as="span" variant="meta">
      {t(
        deletion
          ? "hiddenConversations.gone.deletedTopic"
          : "hiddenConversations.gone.topic",
      )}
      {in_slack ? ` ${t("hiddenConversations.gone.slack")}` : null}
      {deletion ? null : (
        <>
          {" "}
          <TextLink asChild underline="always">
            <Link to="/sessions/hidden">
              {t("hiddenConversations.gone.open")}
            </Link>
          </TextLink>{" "}
          <CopyTopicLink
            link={link}
            // A link within the line, as the one before it.
            className="ms-1 align-baseline text-[length:inherit] leading-[inherit] underline"
          />
        </>
      )}
    </Text>
  );
}

/** In place of one thread: hidden, or not there at all. */
export function MissingTopic({
  conversation,
  link,
  notFound,
}: {
  readonly conversation: string;
  readonly link: string;
  readonly notFound: ReactNode;
}) {
  const { client } = useWerft();
  const read = useQuery(hidingQuery(client, conversation));
  const hidden = read.data?.hidden;
  if (hidden)
    return (
      <HiddenTopicText
        link={link}
        deletion={hidden.deletion}
        in_slack={hidden.in_slack}
      />
    );
  return read.isPending ? null : notFound;
}
