import type { McpFolderReaders } from "@werft-ai/contracts";
import { z } from "zod";
import {
  DOCUMENT_ASKS,
  type DocumentAccountOwner,
  type DocumentAsk,
  type DocumentFileReason,
  type DocumentPlace,
} from "../../mcp/document-place.ts";
import { type WerftMcpCall, type WerftMcpPart, werftTool } from "../part.ts";
import { WERFT_SEND_FILES_TOOL } from "./send-files.ts";

export const DOCUMENT_PLACE_TOOL = "document_place";

export interface DocumentPlaceReader {
  /** The name of the session's Google Drive server; null when it has none. */
  serverOf(sessionId: string): Promise<string | null>;
  /** Null when the session has no Google Drive server. */
  placeOf(
    call: Pick<WerftMcpCall, "sessionId" | "attemptId">,
    asked: DocumentAsk,
  ): Promise<{ server: string; place: DocumentPlace } | null>;
}

const INSTRUCTIONS = `Google Drive is connected here. Before you make a spreadsheet, a document or slides for a person, call \`${DOCUMENT_PLACE_TOOL}\`: it says whether to hand over a file or to make it in Google, and how. To change one made in this conversation, change that same Google file: read it first and write only what changes. Turn a file someone sent into a Google one only when they ask for that.`;

const DESCRIPTION =
  "Use this before you make a spreadsheet, a document or slides for a person, each time. It says whether to hand over a file or to make it in Google Drive, in which folder and with whose account, who can open it there, and what your answer has to say. It only reads.";

/** Who has the account signed in to again, or connects one. */
const WHO: Record<DocumentAccountOwner, string> = {
  person: "the person you are answering, in their own MCP connections in Werft",
  agent: "a manager of this agent, in the agent's settings in Werft",
  workspace: "a workspace owner, in the workspace's MCP servers in Werft",
};

const INSTEAD = "Say in one line that it is a file and why:";

function whyFile(why: DocumentFileReason): string | null {
  if (typeof why === "object") {
    return `${INSTEAD} the Google account has to be signed in to again, by ${WHO[why.signInAgain]}. Use no other account.`;
  }
  switch (why) {
    case "asked":
    case "nothing_said":
      return null;
    case "no_account":
      return `${INSTEAD} no Google account can be used in this conversation.`;
    case "off_here":
      return `${INSTEAD} connected tools are off in this channel.`;
    case "tool_off":
      return `${INSTEAD} making files in Google Drive is not turned on for this agent.`;
    case "folder_closed":
      return `${INSTEAD} the Google account can no longer make files in the default folder, and whoever manages that account can pick another.`;
    case "no_folder":
      return `${INSTEAD} no default folder is set for the Google account, and nobody is here to say which one.`;
  }
}

const UNREAD =
  "Who can open it could not be read. Say just that: neither that someone can open it nor that nobody else can.";

export function whoCanOpen(readers: McpFolderReaders | null): string {
  if (readers === null) return UNREAD;
  const who = [
    ...(readers.anyone ? ["anyone who has the link"] : []),
    ...readers.domains.map((name) => `everyone at ${name}`),
    ...readers.groups.map((name) => `the group ${name}`),
    ...(readers.people > 0
      ? [`${readers.people} given access one by one, the account among them`]
      : []),
  ];
  return `Who can open it, as Google says now: ${who.join("; ")}. Say so in one line, people as a number and never by name.`;
}

const READ_AFTER =
  "Once it is made, read who can open it with `get_file_permissions` and say so in one line, people as a number and never by name. If that fails, say just that it could not be read: neither that someone can open it nor that nobody else can.";

const howInGoogle = (server: string, parent: string) => {
  const tool = (name: string) => `\`mcp__${server}__${name}\``;
  return [
    `Write it as a file first (openpyxl or XlsxWriter, python-pptx, python-docx). Then send that file with ${tool("create_file")}, with its own \`contentMimeType\`${parent}: Google turns it into one of its own.`,
    "Your answer: the conclusion in two or three sentences, a small table with units in its headings if numbers matter, then the link alone on its own line, such as [Open in Google Sheets](…) in the language of the answer, then the line on who can open it. Hand over no file beside it unless they ask.",
    `To change it later, change this same file and never make it again. Read it before each change, even one you made yourself, as people edit it and rows move, then write only the cells or slides that change. Asked for it as an Excel or PowerPoint file, get what is there then with ${tool("download_file_content")} and \`exportMimeType\`, hand it over with \`${WERFT_SEND_FILES_TOOL}\`, and say that later changes in Google are not in it.`,
    `If a call is refused because nobody is there to answer Google's question, hand over the file with \`${WERFT_SEND_FILES_TOOL}\` instead and say why in one line. The file does the work, so add no line on what was not done. If a person said no, hand over none.`,
  ];
};

export function documentPlaceText(
  server: string,
  place: DocumentPlace,
): string {
  switch (place.in) {
    case "file":
      return [
        `Make it a file (.xlsx, .docx or .pptx) in \`out/\` and hand it over with \`${WERFT_SEND_FILES_TOOL}\`.`,
        whyFile(place.why),
      ]
        .filter((line) => line !== null)
        .join("\n\n");
    case "folder": {
      const { id, name, readers } = place.folder;
      return [
        `Make it in Google Drive, in the folder "${name}".`,
        ...howInGoogle(server, `, and \`parentId\` "${id}"`),
        whoCanOpen(readers),
      ].join("\n\n");
    }
    case "own_drive":
      return [
        "Make it in the Google Drive of the person you are answering, with their own account. Give no folder unless they name one.",
        ...howInGoogle(server, ""),
        READ_AFTER,
      ].join("\n\n");
    case "ask_folder":
      return [
        "Make it in Google Drive, in the folder the person names. No default folder is set for this account. If they named one, find it with `search_files`. If not, ask which folder and make nothing before they answer.",
        ...howInGoogle(server, ", and that folder's ID as `parentId`"),
        READ_AFTER,
      ].join("\n\n");
  }
}

/** Where a new spreadsheet, document or slides go, for a session that has Google Drive. */
export function documentPlacePart(places: DocumentPlaceReader): WerftMcpPart {
  return {
    instructions: async ({ sessionId }) =>
      (await places.serverOf(sessionId)) === null ? null : INSTRUCTIONS,
    tools: [
      {
        ...werftTool({
          name: DOCUMENT_PLACE_TOOL,
          description: DESCRIPTION,
          input: z.strictObject({
            asked_for: z
              .enum(DOCUMENT_ASKS)
              .describe(
                "What the person said, in any language: `file` when they said Excel (엑셀, エクセル), Word, PowerPoint or a file; `google` when they said Google Sheets, Docs or Slides, or a Google Drive folder; `not_said` only when none of these words is in what they wrote.",
              ),
          }),
          async call({ asked_for }, call) {
            const found = await places.placeOf(call, asked_for);
            return {
              content: [
                {
                  type: "text",
                  text:
                    found === null
                      ? documentPlaceText("", {
                          in: "file",
                          why: "no_account",
                        })
                      : documentPlaceText(found.server, found.place),
                },
              ],
            };
          },
        }),
        availableTo: async ({ sessionId }) =>
          (await places.serverOf(sessionId)) !== null,
      },
    ],
  };
}
