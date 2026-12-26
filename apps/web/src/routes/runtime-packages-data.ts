// What a worker image carries as one list of tools, and how a word finds them.
// Nothing here knows the console's language: a search answers alike in each.
import type { ImagePackageList } from "@werft-ai/contracts";

export const TOOL_KINDS = ["python", "system", "command"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

/** One name an image carries, however many ways it carries it. */
export interface Tool {
  readonly name: string;
  readonly kinds: readonly ToolKind[];
  /** None for a command that is in no package list. */
  readonly version: string | undefined;
}

/**
 * What people come to do, by the group it is shown in: the tools that do it
 * and the words that find it besides its tools' names.
 */
export const TASKS = [
  {
    id: "pdf",
    group: "documents",
    tools: [
      "pypdf",
      "pdfplumber",
      "pypdfium2",
      "reportlab",
      "pdf2image",
      "pdfminer.six",
      "poppler-utils",
      "pdftotext",
      "pdftoppm",
    ],
    words: ["pdf", "피디에프"],
  },
  {
    id: "word",
    group: "documents",
    tools: ["python-docx"],
    words: ["word", "워드", "ワード", "docx"],
  },
  {
    id: "excel",
    group: "documents",
    tools: ["openpyxl", "xlsxwriter"],
    words: [
      "excel",
      "엑셀",
      "エクセル",
      "xlsx",
      "spreadsheet",
      "스프레드시트",
      "スプレッドシート",
    ],
  },
  {
    id: "powerpoint",
    group: "documents",
    tools: ["python-pptx"],
    words: [
      "powerpoint",
      "파워포인트",
      "パワーポイント",
      "ppt",
      "slide",
      "슬라이드",
      "スライド",
    ],
  },
  {
    id: "pictures",
    group: "documents",
    tools: ["pillow"],
    words: [
      "picture",
      "image",
      "photo",
      "그림",
      "이미지",
      "사진",
      "画像",
      "写真",
    ],
  },
  {
    id: "python",
    group: "development",
    tools: ["python3", "python3.13", "pip"],
    words: ["python", "파이썬", "パイソン"],
  },
  {
    id: "git",
    group: "development",
    tools: ["git", "git-lfs"],
    words: ["git", "깃", "ギット"],
  },
  {
    id: "github",
    group: "development",
    tools: ["gh"],
    words: ["github", "깃허브", "ギットハブ"],
  },
  {
    id: "javascript",
    group: "development",
    tools: ["node", "npm", "npx", "bun"],
    words: [
      "javascript",
      "typescript",
      "nodejs",
      "자바스크립트",
      "ジャバスクリプト",
    ],
  },
  {
    id: "go",
    group: "development",
    tools: ["go"],
    words: ["golang", "고랭", "ゴーラング"],
  },
  {
    id: "build",
    group: "development",
    tools: ["make", "gcc", "g++"],
    words: ["build", "compiler", "빌드", "컴파일러", "ビルド", "コンパイラ"],
  },
  {
    id: "shell",
    group: "development",
    tools: ["bash", "sh", "grep", "find", "curl", "jq"],
    words: ["shell", "셸", "シェル"],
  },
] as const satisfies readonly {
  readonly id: string;
  readonly group: "documents" | "development";
  readonly tools: readonly string[];
  readonly words: readonly string[];
}[];
export type Task = (typeof TASKS)[number];

/** Case, surrounding space and full or half width make no difference. */
const plain = (text: string) => text.normalize("NFKC").trim().toLowerCase();

/** Every name the image carries, once, in order. */
export function toolsOf(
  packages: ImagePackageList["items"][number]["packages"],
): readonly Tool[] {
  const tools = new Map<string, Tool>();
  const add = (kind: ToolKind, name: string, version?: string) => {
    const known = tools.get(name);
    if (known?.kinds.includes(kind)) return;
    tools.set(name, {
      name,
      kinds: [...(known?.kinds ?? []), kind],
      version: known?.version ?? version,
    });
  };
  for (const [name, version] of Object.entries(packages.python))
    add("python", name, version);
  for (const [name, version] of Object.entries(packages.system))
    add("system", name, version);
  for (const name of packages.commands) add("command", name);
  return [...tools.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The task's tools this image has, in the task's order. */
export const taskTools = (tools: readonly Tool[], task: Task) =>
  task.tools.flatMap((name) =>
    tools.filter((tool) => plain(tool.name) === name),
  );

/**
 * The tools a word finds: a task's word or one of its tools' names brings the
 * whole task, and any other name is found by a part of it.
 */
export function findTools(
  tools: readonly Tool[],
  search: string,
): readonly Tool[] {
  const word = plain(search);
  const task = TASKS.find(
    ({ tools: names, words }) =>
      (names as readonly string[]).includes(word) ||
      // One letter starts too many words to mean one of them, but "깃" is one.
      words.some(
        (one) => one === word || (word.length > 1 && one.startsWith(word)),
      ),
  );
  const ofTask = task ? taskTools(tools, task) : [];
  const rank = (tool: Tool) =>
    plain(tool.name) === word ? 0 : ofTask.includes(tool) ? 1 : 2;
  return tools
    .filter((tool) => ofTask.includes(tool) || plain(tool.name).includes(word))
    .sort((a, b) => rank(a) - rank(b));
}
