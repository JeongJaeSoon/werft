import {
  ChatToolGroup,
  ChatToolItem,
  Code,
  StatusText,
  Text,
  VisibleText,
} from "@werft-ai/ui";
import type { JSX } from "react";

import {
  CallView,
  descriptionOf,
  isLong,
} from "../components/session/call-view.tsx";
import { formatSpan } from "./format-span.ts";
import type { ChatItem } from "./session-chat.tsx";
import { useBlockText } from "./text.ts";
import { toolLabel, toolTarget } from "./tool-line.ts";

export type ToolCallItem = Extract<ChatItem, { kind: "tool" }>;

/** How a call ended, where that is not simply done; a running one is not said here. */
function CallEnd({ call }: { readonly call: ToolCallItem }) {
  const { t } = useBlockText();
  return call.result?.error ? (
    <StatusText status="failed">{t("session.chat.failed")}</StatusText>
  ) : call.notRun ? (
    <Text as="span" variant="meta">
      {t("session.chat.notRun")}
    </Text>
  ) : call.stopped ? (
    <Text as="span" variant="meta">
      {t("sessions.status.stopped")}
    </Text>
  ) : null;
}

/**
 * The calls made in a row, folded to their count. A run with a failure says
 * so while folded, and so does one a person's stop cut.
 */
export function ToolCalls({
  calls,
}: {
  readonly calls: readonly ToolCallItem[];
}): JSX.Element {
  const { t, locale } = useBlockText();
  const told =
    calls.find((call) => call.result?.error) ??
    calls.find((call) => call.stopped);
  return (
    <ChatToolGroup
      summary={t("session.chat.tools", { count: calls.length })}
      status={told ? <CallEnd call={told} /> : null}
    >
      {calls.map((call) => {
        const description = descriptionOf(call.input);
        const target = toolTarget(call.input);
        const took =
          call.endedAt === undefined
            ? null
            : Math.round(
                (Date.parse(call.endedAt) - Date.parse(call.at)) / 1e3,
              );
        return (
          <ChatToolItem
            key={call.id}
            name={toolLabel(call.name)}
            target={
              description !== null ? (
                <VisibleText text={description} />
              ) : target === undefined ? undefined : (
                <Code className="text-description">
                  <VisibleText text={target} />
                </Code>
              )
            }
            failed={call.result?.error === true}
            status={<CallEnd call={call} />}
          >
            {call.withheld ? (
              <Text variant="meta">
                {t(
                  call.withheld === "files"
                    ? "session.toolWordsWithheld"
                    : call.withheld === "emptied"
                      ? "session.toolWordsWithheld.sourceEmptied"
                      : "session.sourceDeleted",
                )}
              </Text>
            ) : (
              <CallView
                tool={call.name}
                input={call.input}
                said={
                  description === null || isLong(description)
                    ? []
                    : [description]
                }
                result={
                  call.result === null
                    ? undefined
                    : { text: call.result.text, failed: call.result.error }
                }
                after={
                  took === null || !(took >= 0)
                    ? []
                    : [
                        {
                          id: "call-took",
                          label: t("call.took"),
                          value: (
                            <span className="tabular-nums">
                              {formatSpan(took, locale)}
                            </span>
                          ),
                        },
                      ]
                }
              />
            )}
          </ChatToolItem>
        );
      })}
    </ChatToolGroup>
  );
}
