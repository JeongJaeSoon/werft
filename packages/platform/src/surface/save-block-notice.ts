import type { SaveBlock, UserLocale } from "@werft-ai/contracts";

const NOUNS: Record<
  UserLocale,
  Record<"submodule" | "repository" | "file", [named: string, unnamed: string]>
> = {
  ko: {
    submodule: ["submodule {name}", "submodule 하나"],
    repository: ["저장소 {name}", "저장소"],
    file: ["파일 {name}", "파일 하나"],
  },
  ja: {
    submodule: ["submodule {name}", "あるsubmodule"],
    repository: ["リポジトリ{name}", "リポジトリ"],
    file: ["ファイル{name}", "あるファイル"],
  },
  en: {
    submodule: ["the submodule {name}", "a submodule"],
    repository: ["{name}", "another repository"],
    file: ["the file {name}", "a file"],
  },
};

/**
 * What a cause is about, as a line names it. The name is a code span, as in
 * `unrestoredPathsList`.
 */
export function saveBlockNamed(
  locale: UserLocale,
  { kind, path }: SaveBlock,
): string {
  const [named, unnamed] =
    NOUNS[locale][
      kind.startsWith("submodule_")
        ? "submodule"
        : kind === "nested_repository"
          ? "repository"
          : "file"
    ];
  return path === null ? unnamed : named.replace("{name}", () => `\`${path}\``);
}
