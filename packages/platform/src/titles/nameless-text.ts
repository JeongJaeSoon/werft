import { chatLinkText, NOTATION } from "./chat-notation.ts";

/**
 * Where a person's name (or a group's) and a channel's was. Private-use
 * characters: no message holds one.
 */
const WHO = "\uE000";
const WHERE = "\uE001";
const NAME = `[${WHO}${WHERE}]`;

// What a name cannot leave behind it: the words that only tie it to the rest.
const KO_TIED = [
  "(?:님|씨)?(?:에게|한테|께)(?:서|는|도)?",
  "(?:님|씨)?에(?:서|는|도|서는|서도|서의)?",
  "(?:님|씨)?(?:이랑|랑|과|와)(?:은|는|도)?",
  "(?:님|씨)?(?:으로|로|이나|이|가|은|는|을|를|의|도|만|까지|부터|보다|처럼)",
  "(?:님|씨)?하고(?!\\s*싶)",
  "(?:님|씨|및|야|아)",
].join("|");
const KO = `\\s*(?:${KO_TIED})(?=[\\s\\p{P}${WHO}${WHERE}]|$)`;

// Japanese puts no space after a particle: one of a single letter counts only
// where what follows cannot be the rest of a word it begins ("はじめまして").
const JA_TIED = [
  "について(?:の|は)?",
  "に関する|に関して|における|によると|による|にある|にあった|にいる",
  "という|としての|として",
  "に(?=[あいつおきしなよ])|が(?=[いあおきつやしさ])|で(?=[やいおあつま])",
  "の(?=[あいうおそたつとなはほまみもやよわさしす])|は(?=ど)|を",
  "(?:からの|までの|への|での|との|には|では|とは|にも|でも|から|まで|より|[がはにでとのもへや])(?![ぁ-ん])",
].join("|");
const JA = `\\s*(?:(?:さん|様|さま|くん|君|ちゃん|氏)(?:${JA_TIED})?|${JA_TIED})`;

const TIED = `(?:['’]s\\b|${KO}|${JA})?`;
const BETWEEN = "(?:[\\s,、/&+]|\\b(?:and|or)\\b|그리고|または|および)*";
/** Names said together, each with what ties it. */
const NAMES = `${NAME}${TIED}(?:${BETWEEN}${NAME}${TIED})*`;

// Every pattern below is tried from each place in a text, so none may read far
// ahead of where it starts: the time must grow with the text's length alone.

/**
 * "담당은 @Mina입니다", "The owner is @Mina.": a clause that only names. Tried
 * from where a clause begins, not from every letter of one.
 */
const CLAUSE_ENDS = `.,!?。、！？\\n${WHO}${WHERE}`;
const NAMING = new RegExp(
  `(?<=^|[${CLAUSE_ENDS}])([^${CLAUSE_ENDS}]*)(?:${NAME}\\s*(?:님|씨|さん|様)?(?:입니다|이에요|예요|인데요?|인가요|이고|이야|ですが|でした|です|なので|だが|だ)(?=[\\s\\p{P}]|$)|\\b(?:is|are|was|were)\\s+${NAME}(?=\\s*(?:[.,!?\\n]|$)))\\s*[.,!?。、！？]*`,
  "giu",
);
const ROLE = {
  ko: "담당자?|책임자|작성자|관리자|주인|오너",
  en: "owner|assignee|lead|contact|reviewer|author",
  ja: "担当者?|責任者|作成者|管理者|オーナー",
};
/** The end of a naming clause that says only whose name it is. */
const WHOSE = new RegExp(
  [
    `(?:^|\\s)(?:${ROLE.ko})(?:은|는|이|가)?\\s*$`,
    `の?(?:${ROLE.ja})[はが]?\\s*$`,
    `(?:(?:^|\\s)(?:when|if|because|while|since|and|but))?(?:(?:^|\\s)(?:the|our|its|my|their))?(?:^|\\s)(?:${ROLE.en})\\s*$`,
  ].join("|"),
  "iu",
);
/** What a naming clause says beside the name, where it says something. */
const besideName = (before: string): string => {
  const said = before.replace(WHOSE, "");
  return said !== before && tellsSomething(said) ? `${said}, ` : " ";
};

/** English after which a clause does not read without its name. */
const NEEDED = new RegExp(
  `\\b(can|could|would|will|should|does|did|do|is|are|was|were|has|have|if|whether|when|because|that|why|how|where|what|ask|tell|let|remind|show|help|give|send|invite|notify|ping|assign|thank)\\s+(${NAME})(?:${BETWEEN}${NAME})*(?=\\s+[a-z])`,
  "giu",
);
const LEADS_IN =
  "(?:\\b(?:in|on|at|from|to|with|by|for|of|via|per|between|through|into|cc|and|or|the)\\s+){0,4}";
const LEFT_OUT = new RegExp(`\\s*${LEADS_IN}${NAMES}\\s*`, "giu");

const CJK = "[ぁ-んァ-ヶー一-龠々]";
const BESIDE_CJK = new RegExp(`(${CJK}|[、。])${WHO}(?=${CJK})`, "gu");

/**
 * A Slack post's text without the people and channels it names, for what
 * everyone reads alike: a name goes with the words that only tie it to the
 * rest, and where an English clause needs one, "someone" or "the channel"
 * stands in. Links read as `readableChatText` has them.
 */
export function chatTextWithoutNames(text: string): string {
  let named = false;
  const marked = text.replace(
    NOTATION,
    (whole, _person, channel, _many, url, label) => {
      if (url !== undefined) return chatLinkText(url, label);
      if (whole.startsWith("<!date")) return label ?? "";
      named = true;
      return channel === undefined ? WHO : WHERE;
    },
  );
  if (!named) return marked;
  return marked
    .replace(/\s{2,}/g, (gap) => (gap.includes("\n") ? "\n" : " "))
    .replace(NAMING, (_, before: string) => besideName(before))
    .replace(NEEDED, (_, before: string, name: string) =>
      [before, name === WHO ? "someone" : "the channel"].join(" "),
    )
    .replace(LEFT_OUT, WHO)
    .replace(BESIDE_CJK, "$1")
    .replaceAll(WHO, " ")
    .replace(/[([]\s*(?:(?:참고|参考|cc|see|ref)\s*[:：]?)?\s*[)\]]/gi, " ")
    .replace(/\s+([,!?、。，！？;)\]]|[.:](?=\s|$))/g, "$1")
    .replace(/([,、.!?。！？])(?:\s*[,、:;])+/g, "$1")
    .replace(/^(?:[\s,、:;·。–—!?]|[.-](?=\s|$)|(?:and|or)\s)+/i, "")
    .replace(/(?<![\s,、:;·–—-])[\s,、:;·–—-]+$/, "");
}

// Words that say nothing of what a message is about.
const SAYS_NOTHING = [
  /(?<!\p{L})(?:안녕(?:하세요|하십니까)?|감사(?:합니다|해요)|고마워요?|부탁(?:해요?|드려요|드립니다|합니다)?|확인(?:해|해줘|해주세요|바랍니다|부탁)?|봐(?:줘|주세요)?|주세요|줘|줄래|도와(?:줘|주세요)|좀|혹시|저기|여기|이거|그거|이것|그것|이건|그건|거|것|건데요?|물어본|물어봤는데|말한|얘기한|이야기한|참고|그리고|그럼|네|넵|채널(?:에서|에|의)?)(?!\p{L})/gu,
  /\b(?:hi|hello|hey|thanks?|thank|you|please|pls|fyi|cc|help|see|look|check|ask(?:ed)?|tell|told|said|say|ping|someone|channel|thread|the|a|an|at|in|to|about|this|that|it|here|there|can|could|would|do|does|did|is|are|was|what|and|or|i|me|we|us)\b/giu,
  /(?:よろしく)?お願い(?:いた|致)?(?:します|しました|です)?|こんにち[はわ]|お疲れ(?:様|さま)(?:です|でした)?|ありがとう(?:ございます)?|ご?確認(?:して)?(?:ください|いただけますか)?|見て(?:ください|くれますか)?|[聞言話](?:いて|って|して)いた|これ|それ|ください|件|ですが|です|チャンネル/gu,
];

/** Whether what is left of a text says what it is about. */
export const tellsSomething = (text: string): boolean =>
  /[\p{L}\p{N}]/u.test(
    SAYS_NOTHING.reduce((left, words) => left.replace(words, " "), text),
  );
