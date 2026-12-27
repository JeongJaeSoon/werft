import { defineI18n } from "fumadocs-core/i18n";

export const i18n = defineI18n({
  languages: ["ko", "ja", "en"],
  defaultLanguage: "ko",
  // A translation sits beside its Korean source: `quickstart.ja.mdx`.
  parser: "dot",
});

export type Locale = (typeof i18n.languages)[number];

export function isLocale(value: unknown): value is Locale {
  return i18n.languages.includes(value as Locale);
}

// Read by the inline redirect script before React loads, so it stays a plain string.
export const localeStorageKey = "werft-docs-locale";

export const localeNames: Record<Locale, string> = {
  ko: "한국어",
  ja: "日本語",
  en: "English",
};

interface Messages {
  siteTitle: string;
  siteDescription: string;
  homeLead: string;
  untranslated: string;
  moved: string;
  notFoundTitle: string;
  notFoundLead: string;
  notFoundHome: string;
}

export const messages: Record<Locale, Messages> = {
  ko: {
    siteTitle: "Werft 문서",
    siteDescription: "Werft 개발자 문서",
    homeLead:
      "Werft는 회사가 스스로 일하는 AI 에이전트를 쉽게 만들고 관리하고 운영하는 셀프 호스팅 플랫폼입니다. 세션의 시작·이벤트·승인·제어를 HTTP API로 다룹니다.",
    untranslated: "",
    moved: "이 페이지는 옮겼습니다. 새 위치로 이동합니다.",
    notFoundTitle: "페이지를 찾을 수 없습니다",
    notFoundLead:
      "이 주소에는 페이지가 없습니다. 주소를 확인하거나 문서 첫 화면에서 찾아 주세요.",
    notFoundHome: "문서 첫 화면으로",
  },
  ja: {
    siteTitle: "Werft ドキュメント",
    siteDescription: "Werft 開発者ドキュメント",
    homeLead:
      "Werftは、企業が自ら働くAIエージェントを簡単に作成・管理・運用できるセルフホスト型プラットフォームです。セッションの開始・イベント・承認・制御を HTTP API で扱います。",
    untranslated:
      "このページはまだ日本語に翻訳されていません。韓国語の原文を表示しています。",
    moved: "このページは移動しました。新しい場所へ移ります。",
    notFoundTitle: "ページが見つかりません",
    notFoundLead:
      "このアドレスにはページがありません。アドレスを確認するか、ドキュメントのトップページからお探しください。",
    notFoundHome: "ドキュメントのトップへ",
  },
  en: {
    siteTitle: "Werft Docs",
    siteDescription: "Werft developer documentation",
    homeLead:
      "Werft is a self-hosted platform that makes it easy for companies to build, manage and run AI agents that work on their own. You start sessions, read their events, answer approvals and control them with the HTTP API.",
    untranslated:
      "This page has not been translated into English yet. It is shown in the original Korean.",
    moved: "This page has moved. Taking you to its new place.",
    notFoundTitle: "Page not found",
    notFoundLead:
      "There is no page at this address. Check the address, or start from the documentation home.",
    notFoundHome: "Go to the documentation home",
  },
};

/** Content links are written as `/sessions/start`; each language links within itself. */
export function localizeHref(href: string, lang: Locale): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  return isLocale(href.split("/")[1]) ? href : `/${lang}${href}`;
}
