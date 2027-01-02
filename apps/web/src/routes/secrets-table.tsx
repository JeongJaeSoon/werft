import {
  Badge,
  Code,
  formatTableDateTime,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import { type Locale, type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  names,
  neverUsed,
  type Secret,
  secretAddress,
  secretAddresses,
  secretName,
  withoutValue,
} from "./secrets-data.ts";
import { changedOn, changedText, lastUsedText } from "./secrets-dialogs.tsx";

/** A UTC date, as the day it names wherever it is read. */
export const dayText = (day: string, locale: Locale) =>
  formatTableDateTime(day, locale, { timeZone: "UTC", dateAlone: true });

export interface SecretRow {
  readonly secret: Secret;
  /** Beside the name: where it is kept, what it replaces. */
  readonly tag?: string | undefined;
  /** In place of the last use, which a value held back has none of. */
  readonly state?:
    | {
        readonly label: string;
        readonly variant: "amber" | "gray";
      }
    | undefined;
  readonly notes?: readonly ReactNode[] | undefined;
  readonly actions?: ReactNode;
  /** Its button opens the secret's window, which says all of it. */
  readonly opens?: boolean | undefined;
}

/** How many agents a note names; the rest are a number. */
const NAMED = 3;

const lastText = (t: Translate, locale: Locale, { secret, state }: SecretRow) =>
  state?.label ?? lastUsedText(t, locale, secret);

export function SecretsTable({
  rows,
  requests,
}: {
  readonly rows: readonly SecretRow[];
  /** Which requests a secret goes with, for a list with that column. */
  readonly requests?: ((secret: Secret) => string) | undefined;
}) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={t("menu.secrets")}>
      <Table aria-label={t("menu.secrets")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={3}>
              {t("secrets.column.name")}
            </TableHead>
            <TableHead scope="col" ratio={3}>
              {t("secrets.column.address")}
            </TableHead>
            {requests ? (
              <TableHead scope="col" ratio={2}>
                {t("secrets.requestsFor")}
              </TableHead>
            ) : null}
            <TableHead scope="col" ratio={1.2}>
              {t("secrets.column.last")}
            </TableHead>
            <TableHead scope="col" ratio={2}>
              {t("secrets.column.changed")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="actions">
              <span className="sr-only">{t("settings.column.actions")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const { secret, tag, actions } = row;
            const idle = neverUsed(secret);
            const missing = !idle && withoutValue(secret);
            const unused = secret.hosts.filter((host) => host.unused);
            const state = idle
              ? {
                  label: t("secrets.tag.unused"),
                  variant: "gray" as const,
                }
              : (row.state ??
                (missing
                  ? {
                      label: t("secrets.tag.noValue"),
                      variant: "amber" as const,
                    }
                  : undefined));
            const notes = [
              secret.fields.some((field) => !field.env_name_usable) &&
                t("secrets.nameUnusable"),
              unused.length > 0 &&
                t("secrets.unused", {
                  address: unused.map(secretAddress).join(", "),
                }),
              ...secret.hosts.map(
                ({ unused_for: agents = [], ...host }) =>
                  agents.length > 0 &&
                  t("secrets.unusedFor", {
                    address: secretAddress(host),
                    agents:
                      agents.length > NAMED
                        ? t("secrets.agentsMore", {
                            agents: names(agents.slice(0, NAMED)),
                            count: agents.length - NAMED,
                          })
                        : names(agents),
                  }),
              ),
              missing &&
                t(actions ? "secrets.noValue" : "secrets.noValue.workspace"),
              ...(row.notes ?? []),
            ].filter(Boolean);
            const last = lastText(t, locale, { secret, state });
            return (
              // The row's own button does the same from the keyboard.
              <TableRow
                key={secret.id}
                className="has-[[data-opens-row]]:cursor-pointer"
                onClick={({ target, currentTarget }) => {
                  // A dialog of the row's is drawn elsewhere on the page.
                  if (
                    currentTarget.contains(target as Element) &&
                    !(target as Element).closest("a, button")
                  )
                    currentTarget
                      .querySelector<HTMLElement>("[data-opens-row]")
                      ?.click();
                }}
              >
                <TableCell
                  className="py-2 whitespace-normal"
                  summary={
                    row.opens ? (
                      // Only a long address is cut.
                      <span className="flex min-w-0">
                        <span className="min-w-20 shrink-[1e4] truncate">
                          {secretAddresses(secret)}
                        </span>
                        {[requests?.(secret), state?.label]
                          .filter(Boolean)
                          .map((fact) => (
                            <span key={fact} className="min-w-0 truncate">
                              &nbsp;· {fact}
                            </span>
                          ))}
                      </span>
                    ) : (
                      <TableFacts
                        facts={[
                          secretAddresses(secret),
                          requests?.(secret),
                          state ? last : `${t("secrets.column.last")} ${last}`,
                          `${t("secrets.column.changed")} ${changedText(t, locale, secret)}`,
                        ]}
                      />
                    )
                  }
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <Code className="wrap-anywhere">{secretName(secret)}</Code>
                    {tag ? <Badge>{tag}</Badge> : null}
                  </span>
                  {notes.map((note, at) => (
                    <Text
                      // biome-ignore lint/suspicious/noArrayIndexKey: the notes of a row keep their order
                      key={at}
                      as="span"
                      variant="meta"
                      className="block"
                    >
                      {note}
                    </Text>
                  ))}
                </TableCell>
                <TableCell className="py-2 whitespace-normal">
                  <Code className="wrap-anywhere">
                    {secretAddresses(secret)}
                  </Code>
                </TableCell>
                {requests ? (
                  <TableCell className="py-2 wrap-anywhere whitespace-normal">
                    {requests(secret)}
                  </TableCell>
                ) : null}
                <TableCell>
                  {state ? (
                    <Badge variant={state.variant}>{state.label}</Badge>
                  ) : (
                    last
                  )}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-2">
                    {changedOn(locale, secret.updated_at)} ·
                    {secret.updated_by_name === null ? null : (
                      <MemberPhoto
                        name={secret.updated_by_name}
                        photo={secret.updated_by_photo_url}
                      />
                    )}
                    <span className="min-w-0 truncate">
                      {secret.updated_by_name ?? t("secrets.unknownPerson")}
                    </span>
                  </span>
                </TableCell>
                <TableCell variant="actions" keepOnPhone>
                  {actions}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
