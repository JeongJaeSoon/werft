import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { DmHiddenTopic } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Button,
  Code,
  formatTableDateTime,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { hidingQuery } from "./hidden-conversation.tsx";

/** In place of a conversation that is deleted, or on its way to be. */
export const DELETION = {
  deleting: {
    title: "hiddenConversations.gone.deletingTitle",
    body: "hiddenConversations.gone.deletingBody",
    topic: "hiddenConversations.gone.deletingTopic",
  },
  deleted: {
    title: "hiddenConversations.gone.deletedTitle",
    body: "hiddenConversations.gone.deletedBody",
    topic: "hiddenConversations.gone.deletedTopic",
  },
} as const;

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
      ? t(
          hidden.returns_when_cancelled
            ? "hiddenConversations.bookedOwnerReturns"
            : "hiddenConversations.bookedOwner",
        )
      : deletion || restored_by === "you"
        ? ""
        : t(RESTORED_BY[restored_by]),
    hidden.in_slack ? t("hiddenConversations.gone.slack") : "",
  ].filter(Boolean);
  return (
    <Page
      title={t(
        deletion
          ? DELETION[deletion].title
          : booked
            ? "hiddenConversations.gone.bookedTitle"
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
              ? t(DELETION[deletion].body)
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
  deletion,
  in_slack,
}: Pick<DmHiddenTopic, "deletion" | "in_slack">) {
  const { t } = useI18n();
  return (
    <Text as="span" variant="meta">
      {t(
        deletion ? DELETION[deletion].topic : "hiddenConversations.gone.topic",
      )}
      {in_slack ? ` ${t("hiddenConversations.gone.slack")}` : null}
      {deletion ? null : (
        <>
          {" "}
          <TextLink asChild underline="always">
            <Link to="/sessions/hidden">
              {t("hiddenConversations.gone.open")}
            </Link>
          </TextLink>
        </>
      )}
    </Text>
  );
}

/** In place of one topic of a DM: hidden, or not there at all. */
export function MissingTopic({
  topicId,
  notFound,
}: {
  readonly topicId: string;
  readonly notFound: ReactNode;
}) {
  const { client } = useWerft();
  const read = useQuery(hidingQuery(client, topicId));
  const hidden = read.data?.hidden;
  if (hidden) return <HiddenTopicText {...hidden} />;
  return read.isPending ? null : notFound;
}
