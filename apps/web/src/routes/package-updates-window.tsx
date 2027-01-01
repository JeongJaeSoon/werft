import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, type components, unwrap } from "@werft-ai/client";
import type {
  RepositoryUpdateResponse,
  StartRepositoryUpdateResponse,
} from "@werft-ai/contracts/package-security";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  DialogFooter,
  Field,
  FieldDescription,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { agentSummariesQuery } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { agentRefusal } from "../components/agent-refusal.ts";
import { lookedUpText } from "../components/channel-text.ts";
import { reasonCode } from "../components/refusal.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { browserZone } from "./agent-detail/routine-form.tsx";
import {
  routineRefusal,
  scheduleWords,
  weekdayName,
} from "./agent-detail/routines.tsx";
import {
  useSlackBindings,
  useSlackChannelNames,
} from "./agent-detail/slack/queries.ts";
import {
  packageSecurityKey,
  type RepositoryUpdate,
  updateQuery,
} from "./package-security-data.ts";
import {
  advisoryUrl,
  CloseButton,
  Facts,
  Lines,
  OutsideLink,
  PackageWindow,
  Reading,
  WindowTitle,
} from "./package-security-windows.tsx";
import {
  automaticWords,
  PackageName,
  SeverityBadge,
  UpdateState,
  versionChange,
  WorstBadge,
} from "./package-security-words.tsx";

type Schedule = components["schemas"]["CreateRoutineRequest"]["schedule"];

/** The same key for the same request, so a repeat after a lost answer does nothing twice. */
function useAttempt() {
  const last = useRef<{ key: string; json: string } | null>(null);
  return (body: unknown) => {
    const json = JSON.stringify(body);
    if (last.current?.json !== json)
      last.current = { key: crypto.randomUUID(), json };
    return last.current.key;
  };
}

/** A repository: what to update, who updates it, and whether it is on its own. */
export function RepositoryWindow({
  row: listed,
  onClose,
}: {
  readonly row: RepositoryUpdate;
  readonly onClose: () => void;
}) {
  const { client } = useWerft();
  const [automatic, setAutomatic] = useState(false);
  const detail = useQuery(updateQuery(client, listed.repository_id));
  return (
    <PackageWindow step={automatic ? "automatic" : "facts"} onClose={onClose}>
      {automatic && detail.data ? (
        <AutomaticUpdates
          row={detail.data}
          onDone={() => setAutomatic(false)}
        />
      ) : (
        <RepositoryFacts
          row={detail.data ?? listed}
          detail={detail}
          onAutomatic={() => setAutomatic(true)}
          onClose={onClose}
        />
      )}
    </PackageWindow>
  );
}

function RepositoryFacts({
  row,
  detail,
  onAutomatic,
  onClose,
}: {
  readonly row: RepositoryUpdate;
  readonly detail: Parameters<
    typeof Reading<RepositoryUpdateResponse>
  >[0]["query"];
  readonly onAutomatic: () => void;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { automatic, pull_request: pullRequest, session } = row;
  const updater = useQuery({
    ...agentSummariesQuery(client, automatic ? [automatic.agent_id] : []),
    enabled: automatic?.on === true,
  }).data?.items.find(({ id }) => id === automatic?.agent_id)?.name;
  const on = automatic?.on === true;
  const autoWords = automaticWords(t, locale, automatic);
  return (
    <>
      <WindowTitle badge={<WorstBadge row={row} />}>{row.name}</WindowTitle>
      <Facts
        items={[
          [
            t("packageSecurity.column.state"),
            <span
              key="state"
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              <UpdateState row={row} pullRequest={false} />
              {pullRequest ? (
                <OutsideLink href={pullRequest.url}>
                  PR #{pullRequest.number}
                </OutsideLink>
              ) : session ? (
                <TextLink asChild className="font-normal">
                  <Link to="/sessions/$id" params={{ id: session.session_id }}>
                    {t("packageSecurity.openSession")}
                  </Link>
                </TextLink>
              ) : null}
            </span>,
          ],
          [
            t("packageSecurity.column.automatic"),
            <span
              key="automatic"
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              {on && updater ? `${autoWords} · ${updater}` : autoWords}
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 font-normal"
                aria-label={`${t("packageSecurity.column.automatic")}: ${t(on ? "packageSecurity.change" : "packageSecurity.turnOn")}`}
                disabled={detail.data === undefined}
                onClick={onAutomatic}
              >
                {t(on ? "packageSecurity.change" : "packageSecurity.turnOn")}
              </Button>
            </span>,
          ],
        ]}
      />
      {on && pullRequest ? (
        <Text variant="sub">{t("packageSecurity.automatic.waits")}</Text>
      ) : null}
      {on && automatic.left_out > 0 ? (
        <Text variant="sub">
          {t("packageSecurity.leftOut", { count: automatic.left_out })}
        </Text>
      ) : null}
      {on && automatic.leaves_out_dependabot ? (
        <Text variant="sub">{t("packageSecurity.dependabot.leftOut")}</Text>
      ) : null}
      {row.packages.length === 0 ? null : (
        <Lines
          title={t("packageSecurity.packages", { count: row.packages.length })}
          items={row.packages.map((one) => ({
            key: JSON.stringify([one.registry, one.name, one.version]),
            what: (
              <>
                <span>
                  <PackageName name={one.name} version={versionChange(one)} />
                </span>
                <SeverityBadge severity={one.severity} />
                {one.pull_request ? (
                  <OutsideLink href={one.pull_request.url}>
                    Dependabot PR #{one.pull_request.number}
                  </OutsideLink>
                ) : null}
              </>
            ),
            more: <Advisories of={one} />,
          }))}
        />
      )}
      {row.state === "needed" || row.state === "failed" ? (
        <Reading query={detail}>
          {(data) => <HandOver row={data} onClose={onClose} />}
        </Reading>
      ) : (
        <DialogFooter>
          <CloseButton />
        </DialogFooter>
      )}
    </>
  );
}

/** The first advisory by its words, and how many more there are. */
function Advisories({
  of: { advisories },
}: {
  readonly of: RepositoryUpdate["packages"][number];
}) {
  const { t } = useI18n();
  const [first, ...others] = advisories;
  if (first === undefined) return null;
  const words = first.summary || first.id;
  return (
    <span className="flex items-center gap-1">
      <span className="min-w-0 truncate">
        <OutsideLink href={advisoryUrl(first.id)} title={words}>
          {/* On a phone the link is a flex box, which cuts only what it holds. */}
          <span className="truncate">{words}</span>
        </OutsideLink>
      </span>
      {others.length === 0 ? null : (
        <span className="flex-none text-subtle-foreground">
          {t("packageSecurity.andMore", { count: others.length })}
        </span>
      )}
    </span>
  );
}

/** Which agent is to update it, and the button that starts its session. */
function HandOver({
  row,
  onClose,
}: {
  readonly row: RepositoryUpdateResponse;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const role = useRole();
  const keyOf = useAttempt();
  // The one that last worked in it comes first.
  const [agentId, setAgentId] = useState(row.agents[0]?.id ?? "");
  const start = useMutation<StartRepositoryUpdateResponse, ApiError>({
    mutationFn: () => {
      const body = {
        repository_id: row.repository_id,
        agent_id: agentId,
        locale,
      };
      return unwrap(
        client.POST("/v1/workspace/package-security/update-sessions", {
          params: { header: { "Idempotency-Key": keyOf(body) } },
          body,
        }),
      ) as Promise<StartRepositoryUpdateResponse>;
    },
    onSuccess: async ({ started, pull_request: pullRequest }) => {
      await queryClient.invalidateQueries({
        queryKey: packageSecurityKey(client),
      });
      notify(
        started
          ? t("packageSecurity.started")
          : pullRequest
            ? t("packageSecurity.pullRequestOpen", {
                number: pullRequest.number,
              })
            : t("packageSecurity.underWay"),
      );
      if (started) onClose();
    },
  });
  if (row.agents.length === 0)
    return (
      <>
        <Text variant="sub">{t("packageSecurity.noAgent")}</Text>
        <DialogFooter>
          <CloseButton />
        </DialogFooter>
      </>
    );
  return (
    <>
      <div className="flex flex-col gap-3">
        <Field>
          <FieldLabel>{t("packageSecurity.agent")}</FieldLabel>
          <Choice
            value={agentId}
            onChange={setAgentId}
            options={row.agents.map(({ id, name }) => [id, name])}
          />
        </Field>
        <Text variant="sub">{t("packageSecurity.what")}</Text>
        <Text variant="sub">{t("packageSecurity.whoSees")}</Text>
        {start.error ? (
          <RefusalNote>{agentRefusal(t, start.error, role)}</RefusalNote>
        ) : null}
      </div>
      <DialogFooter>
        <CloseButton />
        <Button
          type="button"
          busy={start.isPending && t("common.working")}
          onClick={() => start.mutate()}
        >
          {t(
            row.state === "failed"
              ? "packageSecurity.startAgain"
              : "packageSecurity.start",
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

function Choice({
  label,
  value,
  onChange,
  options,
}: {
  readonly label?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly (readonly [value: string, label: string])[];
}) {
  return (
    <div className="*:data-[slot=native-select-wrapper]:w-full">
      <NativeSelect
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([option, text]) => (
          <NativeSelectOption key={option} value={option}>
            {text}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

// Monday first, as a week reads; 0 is Sunday.
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
const HOURS = Array.from(
  { length: 24 },
  (_, hour) => `${String(hour).padStart(2, "0")}:00`,
);
/** The schedule it has, where that is not one day a week. */
const AS_IT_IS = "as-it-is";

/**
 * The routine that updates one repository on its own. Another agent or channel
 * makes a new one, which takes the present one's place; its name and what it
 * is told go along.
 */
function AutomaticUpdates({
  row,
  onDone,
}: {
  readonly row: RepositoryUpdateResponse;
  readonly onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const role = useRole();
  const keyOf = useAttempt();
  const present = row.automatic;
  const on = present?.on === true;
  const [agentId, setAgentId] = useState(
    present?.agent_id ?? row.agents[0]?.id ?? "",
  );
  const kept = present?.schedule;
  const weekly =
    kept?.kind === "weekly" && kept.days.length === 1 ? kept : null;
  const [day, setDay] = useState(
    kept && !weekly ? AS_IT_IS : String(weekly?.days[0] ?? 1),
  );
  const [time, setTime] = useState(weekly?.time ?? "10:00");
  const [picked, setPicked] = useState<string | null>(null);

  // One it has though it is no longer offered is still named.
  const former =
    present && !row.agents.some(({ id }) => id === present.agent_id)
      ? present.agent_id
      : null;
  const formerName = useQuery({
    ...agentSummariesQuery(client, former ? [former] : []),
    enabled: former !== null,
  }).data?.items.find(({ id }) => id === former)?.name;
  const bindings = useSlackBindings(agentId, agentId !== "");
  const channels = (bindings.data?.items ?? []).flatMap((binding) =>
    binding.surface_kind !== "dm" &&
    binding.external_surface_id !== null &&
    binding.status === "ready" &&
    binding.revoked_at === null
      ? [{ bindingId: binding.id, channelId: binding.external_surface_id }]
      : [],
  );
  const names = useSlackChannelNames(
    agentId,
    channels.map((channel) => channel.channelId),
  );
  const channel =
    channels.find(({ bindingId }) => bindingId === picked) ??
    channels.find(({ channelId }) => channelId === present?.channel_id) ??
    channels[0];

  const done = async (words: string) => {
    await queryClient.invalidateQueries({
      queryKey: packageSecurityKey(client),
    });
    notify(words);
    onDone();
  };
  const save = useMutation<unknown, ApiError>({
    mutationFn: async () => {
      const schedule: Schedule =
        day === AS_IT_IS && kept
          ? kept
          : { kind: "weekly", days: [Number(day)], time };
      const before = present
        ? (
            await unwrap(
              client.GET("/v1/routines/{id}", {
                params: {
                  path: { id: present.routine_id },
                  query: { limit: 1 },
                },
              }),
            )
          ).routine
        : null;
      const words = {
        name: before?.name ?? t("packageSecurity.auto.routineName"),
        instructions:
          before?.instructions ?? t("packageSecurity.auto.instructions"),
        schedule,
        time_zone: before?.time_zone ?? browserZone(),
        // Who saves has read what the channel then sees.
        includes_dependabot_alerts: true,
      };
      if (
        before &&
        on &&
        before.agent_id === agentId &&
        before.channel_id === channel?.channelId
      )
        return unwrap(
          client.PUT("/v1/routines/{id}", {
            params: { path: { id: before.id } },
            body: { ...words, revision: before.revision ?? 0 },
          }),
        );
      const body = {
        ...words,
        binding_id: channel?.bindingId ?? "",
        thread_ts: null,
        kind: "task" as const,
        sources: null,
        run_token_max: before?.run_token_max ?? null,
        updates_repository_id: row.repository_id,
      };
      return unwrap(
        client.POST("/v1/agents/{id}/routines", {
          params: {
            path: { id: agentId },
            header: { "Idempotency-Key": keyOf([agentId, body]) },
          },
          body,
        }),
      );
    },
    onSuccess: () =>
      done(t(on ? "packageSecurity.auto.saved" : "packageSecurity.auto.on")),
  });
  const turnOff = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/routines/{id}", {
          params: { path: { id: present?.routine_id ?? "" } },
        }),
      ),
    onSuccess: () => done(t("packageSecurity.auto.off")),
  });
  const busy = save.isPending || turnOff.isPending;
  const error = save.error ?? turnOff.error;
  return (
    <>
      <WindowTitle>
        {t("packageSecurity.auto.title", { name: row.name })}
      </WindowTitle>
      <Text variant="sub">{t("packageSecurity.auto.what")}</Text>
      {agentId === "" ? (
        <Text>{t("packageSecurity.noAgent")}</Text>
      ) : (
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel>{t("packageSecurity.auto.agent")}</FieldLabel>
            <Choice
              value={agentId}
              onChange={(next) => {
                setAgentId(next);
                setPicked(null);
              }}
              options={[
                ...(former ? [[former, formerName ?? former] as const] : []),
                ...row.agents.map(({ id, name }) => [id, name] as const),
              ]}
            />
          </Field>
          <Field>
            <span className="font-medium text-control">
              {t("packageSecurity.auto.when")}
            </span>
            <div className="grid grid-cols-2 gap-2">
              <Choice
                label={t("packageSecurity.auto.day")}
                value={day}
                onChange={setDay}
                options={[
                  ...(kept && !weekly
                    ? [[AS_IT_IS, scheduleWords(t, locale, kept)] as const]
                    : []),
                  ...WEEK.map(
                    (one) =>
                      [
                        String(one),
                        t("packageSecurity.auto.everyWeek", {
                          day: weekdayName(locale, one, "long"),
                        }),
                      ] as const,
                  ),
                ]}
              />
              {day === AS_IT_IS ? null : (
                <Choice
                  label={t("packageSecurity.auto.time")}
                  value={time}
                  onChange={setTime}
                  options={[...new Set([...HOURS, time])]
                    .sort()
                    .map((one) => [one, one] as const)}
                />
              )}
            </div>
          </Field>
          <Reading query={bindings}>
            {() =>
              channel === undefined ? (
                <Text>{t("packageSecurity.auto.noChannel")}</Text>
              ) : (
                <Field>
                  <FieldLabel>{t("packageSecurity.auto.channel")}</FieldLabel>
                  <Choice
                    value={channel.bindingId}
                    onChange={setPicked}
                    options={channels.map(({ bindingId, channelId }) => [
                      bindingId,
                      lookedUpText(t, names.data?.items, channelId) ??
                        channelId,
                    ])}
                  />
                  <FieldDescription>
                    {t("packageSecurity.auto.channelSees")}
                  </FieldDescription>
                </Field>
              )
            }
          </Reading>
        </div>
      )}
      {error ? (
        <RefusalNote>
          {reasonCode(error) === "repository_not_on"
            ? t("packageSecurity.auto.repositoryNotOn")
            : routineRefusal(t, error, role)}
        </RefusalNote>
      ) : null}
      <DialogFooter>
        {on ? (
          <Button
            type="button"
            variant="outline"
            className="sm:mr-auto max-md:order-1 max-md:basis-full!"
            disabled={busy}
            busy={turnOff.isPending && t("common.working")}
            onClick={() => {
              save.reset();
              turnOff.mutate();
            }}
          >
            {t("packageSecurity.auto.turnOff")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onDone}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          disabled={busy || channel === undefined}
          busy={save.isPending && t("common.working")}
          onClick={() => {
            turnOff.reset();
            save.mutate();
          }}
        >
          {t(on ? "packageSecurity.auto.save" : "packageSecurity.turnOn")}
        </Button>
      </DialogFooter>
    </>
  );
}
