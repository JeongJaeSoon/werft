import { queryOptions } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type { MaskingRepository, MaskingRule } from "@werft-ai/contracts";
import type { ComponentProps, JSX } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText } from "../auth/guard.tsx";
import { reasonCode } from "../components/refusal.ts";
import type { MessageKey, Translate } from "../i18n/i18n.tsx";

/** Which form is open: a new rule's, a saved rule's by its id, or none. */
export type OpenRule = "add" | (string & {}) | null;

/** A link to one of these forms, or back to the list. */
export type RuleLink = (
  props: Omit<ComponentProps<"a">, "href" | "target"> & {
    readonly rule: OpenRule;
  },
) => JSX.Element;

/** A rule to try, with the value it is meant to mask where one is given. */
export type TriedRule = {
  readonly regex: string;
  readonly blocks_push: boolean;
  readonly example?: string;
};

export const maskingRulesKey = (client: ApiClient) =>
  scopedKey(client, "masking-rules");

export const maskingRulesQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: maskingRulesKey(client),
    queryFn: () => unwrap(client.GET("/v1/workspace/masking-rules")),
    retry: false,
  });

/** What a rule not saved yet masks of the last week; kept only while shown. */
export const maskingPreviewQuery = (
  client: ApiClient,
  body: TriedRule | null,
) =>
  queryOptions({
    queryKey: [...scopedKey(client, "masking-rule-preview"), body],
    queryFn: ({ signal }) =>
      unwrap(
        client.POST("/v1/workspace/masking-rules/preview", {
          body: body as TriedRule,
          signal,
        }),
      ),
    enabled: body !== null,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

/** Where the company repository's rules are changed. */
export const ruleFileUrl = ({ full_name, branch }: MaskingRepository) =>
  `https://github.com/${full_name}/blob/${branch.split("/").map(encodeURIComponent).join("/")}/.werft/masking.toml`;

const REASONS: Readonly<Record<string, MessageKey>> = {
  regex_invalid: "maskingRules.error.unusable",
  rules_unusable: "maskingRules.error.together",
  masking_rule_name_taken: "maskingRules.error.taken",
  rules_changing: "maskingRules.error.changing",
  masking_repository_visible: "maskingRules.unseen.visible",
  github_unreachable: "maskingRules.unseen.unsure",
};

/** Which field a refusal is about, its words, and what the filter itself said. */
export function ruleRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
): {
  readonly field: "name" | "regex" | null;
  readonly text: string;
  readonly said: readonly string[];
} {
  const reason = String(reasonCode(error));
  const key = REASONS[reason];
  const issues = (error.details as { issues?: unknown } | null)?.issues;
  return {
    field:
      reason === "masking_rule_name_taken"
        ? "name"
        : reason === "regex_invalid" || reason === "rules_unusable"
          ? "regex"
          : null,
    text: key ? t(key) : refusalText(t, error, "workspace.manage", role),
    said: Array.isArray(issues) ? issues.map(String) : [],
  };
}

/** What another person changed of the rule: each field and its value now. */
export function changedFields(
  t: Translate,
  before: MaskingRule,
  now: MaskingRule,
): { readonly label: string; readonly value: string }[] {
  return [
    ...(before.name === now.name
      ? []
      : [{ label: t("maskingRules.name"), value: now.name }]),
    ...(before.regex === now.regex
      ? []
      : [{ label: t("maskingRules.regex"), value: now.regex }]),
    ...(before.blocks_push === now.blocks_push
      ? []
      : [
          {
            label: t("maskingRules.blocksPush"),
            value: t(
              now.blocks_push
                ? "maskingRules.changed.on"
                : "maskingRules.changed.off",
            ),
          },
        ]),
  ];
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** From this length on, a run of letters and digits is random, not a word. */
const RANDOM_LENGTH = 12;

/**
 * A pattern for values like the example: its digits may be any digits, a long
 * run of letters and digits any such run, and the rest stays as written.
 */
export function regexLike(example: string): string {
  return example
    .trim()
    .split(/([-_.:/# ]+)/)
    .map((part) => {
      if (
        part.length >= RANDOM_LENGTH &&
        /^[0-9A-Za-z]+$/.test(part) &&
        /[A-Za-z]/.test(part)
      ) {
        const upper = /[A-Z]/.test(part) ? "A-Z" : "";
        const lower = /[a-z]/.test(part) ? "a-z" : "";
        return `[0-9${upper}${lower}]{${part.length}}`;
      }
      return escaped(part).replace(/[0-9]+/g, ({ length }) =>
        length > 1 ? `[0-9]{${length}}` : "[0-9]",
      );
    })
    .join("");
}
