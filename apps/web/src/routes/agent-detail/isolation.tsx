import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { AgentDetail, SecurityLevel } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  PHONE_QUERY,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  RowList,
  RowListItem,
  Section,
  SettingRow,
  useMediaQuery,
} from "@werft-ai/ui";
import { useState } from "react";
import {
  agentListsFilter,
  agentQuery,
  queryKeysOf,
} from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { reasonKey } from "../../components/refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import { useI18n } from "../../i18n/i18n.tsx";

/** Weakest first. */
const LEVELS: readonly SecurityLevel[] = ["reduced", "standard", "highest"];
const lowers = (from: SecurityLevel, to: SecurityLevel) =>
  LEVELS.indexOf(to) < LEVELS.indexOf(from);

const WORDS = {
  reduced: {
    name: "agent.isolation.reduced",
    hint: "agent.isolation.reduced.hint",
  },
  standard: {
    name: "agent.isolation.standard",
    hint: "agent.isolation.standard.hint",
  },
  highest: {
    name: "agent.isolation.highest",
    hint: "agent.isolation.highest.hint",
  },
} as const;

const REFUSALS = {
  isolation_level_below_lowest: "agent.isolation.belowLowest",
  isolation_level_unavailable: "agent.isolation.unavailable",
} as const;

const refusalOf = (detail: AgentDetail, level: SecurityLevel) =>
  detail.unavailable_security_levels?.find((refused) => refused.level === level)
    ?.reason;

/**
 * The level the agent's next worker really runs at on this installation, as
 * the scheduler chooses it (`chooseWorkerIsolation`); null where it waits.
 */
export function runsAt(detail: AgentDetail): SecurityLevel | null {
  const lowest = LEVELS.findIndex(
    (level) => refusalOf(detail, level) !== "isolation_level_below_lowest",
  );
  const asked = Math.max(LEVELS.indexOf(detail.agent.security_level), lowest);
  const gvisor = detail.standard_runtime_available !== false;
  const vm = refusalOf(detail, "highest") !== "isolation_level_unavailable";
  let level = LEVELS[asked];
  if (level === "highest" && !vm) {
    if (!gvisor) return null;
    level = "standard";
  } else if (level === "standard" && !gvisor) level = "reduced";
  return level && LEVELS.indexOf(level) >= lowest ? level : null;
}

/** The line under a level: what it does on this installation. */
function hintOf(detail: AgentDetail, level: SecurityLevel) {
  if (detail.standard_runtime_available !== false || level === "highest")
    return WORDS[level].hint;
  if (level === "reduced") return "agent.isolation.reduced.alone";
  // Refused itself, it is not what a session would run at.
  if (refusalOf(detail, "standard")) return null;
  return refusalOf(detail, "reduced")
    ? "agent.isolation.standard.waits"
    : "agent.isolation.standard.asReduced";
}

/** What saving the lower level changes on this installation. */
function loweringOf(detail: AgentDetail, to: SecurityLevel) {
  const from = detail.agent.security_level;
  const gvisor = detail.standard_runtime_available;
  const vm = refusalOf(detail, "highest") !== "isolation_level_unavailable";
  if (gvisor === false) {
    if (to === "standard" && refusalOf(detail, "reduced"))
      return "agent.isolation.lowerWaits";
    if (from === "standard") return "agent.isolation.lowerSameWithoutGvisor";
    if (!vm) return "agent.isolation.lowerStarts";
  }
  if (gvisor && !vm && from === "highest" && to === "standard")
    return "agent.isolation.lowerSameWithoutVm";
  return to === "reduced"
    ? "agent.isolation.lowerToReduced"
    : "agent.isolation.lowerToStandard";
}

/**
 * How closely the agent's workers are fenced off from the server. Not a
 * permission, so it stands apart from the settings that are. A level the
 * installation refuses says why in its place; lowering asks first.
 */
export function AgentIsolation({ detail }: { readonly detail: AgentDetail }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const { id, security_level: current } = detail.agent;
  const [lowering, setLowering] = useState<SecurityLevel | null>(null);
  const save = useMutation<
    unknown,
    ApiError,
    { readonly level: SecurityLevel; readonly confirmed?: boolean }
  >({
    mutationFn: async ({ level, confirmed = false }) => {
      // Someone may have raised it since this screen read it: what looks like
      // raising here would then lower it unasked.
      if (!confirmed) {
        const latest = await queryClient.fetchQuery({
          ...agentQuery(client, id),
          staleTime: 0,
        });
        if (lowers(latest.agent.security_level, level)) {
          setLowering(level);
          return;
        }
      }
      return unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id } },
          body: { security_level: level },
        }),
      );
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agent(id),
        exact: true,
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
  });
  const title = t("agent.isolation.title");
  const refusal = save.error ? reasonKey(save.error, REFUSALS) : null;
  const phone = useMediaQuery(PHONE_QUERY, false);
  const pick = (next: SecurityLevel) => {
    if (lowers(current, next)) setLowering(next);
    else save.mutate({ level: next });
  };
  return (
    <Section title={title} description={t("agent.isolation.description")}>
      <div className={SECTION_BODY}>
        {phone ? (
          <RowList variant="joined">
            <SettingRow
              title={t("agent.docker.column.level")}
              locked={manages ? undefined : t("guard.only.agentManager")}
              choice={{
                value: current,
                busy: save.isPending,
                options: LEVELS.map((level) => {
                  const hint = hintOf(detail, level);
                  const refused = refusalOf(detail, level);
                  return {
                    value: level,
                    label: t(WORDS[level].name),
                    disabled: refused !== undefined && level !== current,
                    hint:
                      hint || refused ? (
                        <>
                          {hint ? t(hint) : null}
                          {refused ? (
                            <span className="block">
                              {t(REFUSALS[refused])}
                            </span>
                          ) : null}
                        </>
                      ) : undefined,
                  };
                }),
                onChange: (value) => pick(value as SecurityLevel),
              }}
            />
          </RowList>
        ) : (
          <RadioGroup
            aria-label={title}
            value={current}
            disabled={!manages || save.isPending}
            onValueChange={(value) => pick(value as SecurityLevel)}
          >
            <RowList variant="joined">
              {LEVELS.map((level) => {
                const refused = refusalOf(detail, level);
                const hint = hintOf(detail, level);
                // The level the agent already has is never refused.
                const disabled = refused !== undefined && level !== current;
                return (
                  <RowListItem key={level} className="max-lg:pt-3">
                    <Field orientation="horizontal" data-disabled={disabled}>
                      <RadioGroupItem value={level} disabled={disabled} />
                      <FieldContent className="gap-1">
                        <FieldLabel>{t(WORDS[level].name)}</FieldLabel>
                        <FieldDescription>
                          {hint ? t(hint) : null}
                          {refused ? (
                            <span className="block">
                              {t(REFUSALS[refused])}
                            </span>
                          ) : null}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                  </RowListItem>
                );
              })}
            </RowList>
          </RadioGroup>
        )}
        <RefusalNote>
          {refusal
            ? t(refusal)
            : save.error && agentRefusal(t, save.error, role)}
        </RefusalNote>
        <ConfirmDialog
          role="alertdialog"
          open={lowering !== null && manages}
          onOpenChange={(open) => {
            if (!open) setLowering(null);
          }}
          title={t("agent.isolation.lowerTitle", {
            level: lowering ? t(WORDS[lowering].name) : "",
          })}
          consequence={t(loweringOf(detail, lowering ?? "standard"))}
          confirmLabel={t("agent.isolation.lower")}
          cancelLabel={t("common.cancel")}
          onConfirm={() => {
            if (lowering) save.mutate({ level: lowering, confirmed: true });
            setLowering(null);
          }}
        />
      </div>
    </Section>
  );
}
