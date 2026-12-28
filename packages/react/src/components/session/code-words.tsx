import { type CodeLabels, CodeLabelsProvider } from "@werft-ai/ui";
import { type JSX, type ReactNode, useMemo } from "react";

import { defaultMessages, type ModuleMessages } from "../../messages/index.ts";
import { useOptionalWerft } from "../../provider.tsx";

const LOCALE_TAG = { ko: "ko-KR", en: "en-US", ja: "ja-JP" } as const;

function labelsOf(
  messages: ModuleMessages,
  locale: keyof typeof LOCALE_TAG,
): CodeLabels {
  const number = (value: number) => value.toLocaleString(LOCALE_TAG[locale]);
  return {
    command: messages["code.command"],
    code: messages["code.code"],
    copyCommand: messages["code.copyCommand"],
    copyOutput: messages["code.copyOutput"],
    copyCode: messages["code.copyCode"],
    copied: messages["code.copied"],
    showAll: (lines) =>
      messages["code.showAll"].replace("{lines}", number(lines)),
    showAllBefore: (lines) =>
      messages["code.showAllBefore"].replace("{lines}", number(lines)),
    showLess: messages["code.showLess"],
    noOutput: messages["code.noOutput"],
    exitCode: (code) =>
      messages["code.exitCode"].replace("{code}", String(code)),
    failed: messages["code.failed"],
    cut: (characters) =>
      messages["code.cut"].replace("{characters}", number(characters)),
    cutOf: (characters, total) =>
      messages["code.cutOf"]
        .replace("{characters}", number(characters))
        .replace("{total}", number(total)),
  };
}

/**
 * The words of the command, output and code parts below it, in the reader's
 * language; Korean outside a provider, as a component there reads.
 */
export function CodeWords({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  const werft = useOptionalWerft();
  const locale =
    werft && Object.hasOwn(LOCALE_TAG, werft.locale) ? werft.locale : "ko";
  const messages = werft?.messages ?? defaultMessages.ko;
  const labels = useMemo(() => labelsOf(messages, locale), [messages, locale]);
  return <CodeLabelsProvider value={labels}>{children}</CodeLabelsProvider>;
}
