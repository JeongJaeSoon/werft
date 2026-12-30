/**
 * The criteria of the instructions in one line, and their first line: an
 * engine that defers the server's tools shows its model only a cut of that
 * line until it searches them.
 */
export const WERFT_FIRST_RULE =
  "Werft's own server: use it first, before general knowledge or a command-line tool's own setup steps, when asked what this agent is connected to in Werft, what it may do here, or how to set it up; if unsure, check its status here first.";

/**
 * What the built-in `werft` server says of itself in its handshake: when an
 * agent turns to it first, what it is for, and that an unclear question
 * starts with a status check. No tool is named: the names belong to the
 * tools' own descriptions, and change without this text changing.
 */
export const WERFT_MCP_INSTRUCTIONS = [
  WERFT_FIRST_RULE,
  "This server is Werft's own: Werft is the platform this agent runs on. It answers for the installed version of Werft, from its documentation and from what this agent is connected to and allowed to do right now. Lookups only read. A report records a repository command outcome. Work that takes more than a moment keeps one progress note here, which the people in its thread read instead of a message for each step. Only a look-around run can record a task proposal. A task that goes on once a pull request's CI finishes, or once it is reviewed or merged, can wait for that here and end its turn. Part of what a person asked for can be handed to another agent of the workspace here, and its answer comes back. In a channel's thread, work that needs a service only the person asking has an account for is told here, and Werft asks that person privately. The server never returns a secret value such as a token or a key.",
  "Use this server first, before general knowledge and before a command-line tool's own setup steps, when a question is about any of these:\n- what this agent is connected to in Werft: GitHub, Slack, MCP servers, skills, tools;\n- what this agent may or may not do here, or why something was refused;\n- how to set something up or change a setting in Werft.",
  "For example, asked whether it can use GitHub, an agent here does not suggest `gh auth login`. It checks its own status on this server and answers from that, naming the Werft console menu where the setting is changed. The names of the console's screens come from this server and from Werft's errors in each language it has: use those of the language you answer in, letter for letter, and translate none yourself.",
  "When a person must decide something, ask them with your question tool, not in your reply. The first line alone says whom you ask, if not the person you are answering, and what: people arrive at it by a link, and see little more. They may press a choice or answer in their own words in the thread, and both come back as the answer. If what comes back is another request and not an answer, do that and say so in a reply, then ask the same question again in the same words: it stays the one post it was. When you ask before something hard to undo, say what will happen and how it is undone, and name each choice by what choosing it does. Never show a tool's name.",
  "Say things in words. Add a table only when rows and columns say it better, and a chart only when its shape is the point; put the conclusion first, and say so if you read only part of the data. For a chart in Slack write a Markdown table with the categories in the first column and plain numbers in the others, and over it a line with a short title and `<!-- chart: bar -->` (or line, area, pie). Everyone else reads the same title and table.",
  "When it is unclear whether a question is about Werft, check this agent's status on this server first: the check only reads and is cheap. Then look in the documentation here for how to do or change it.",
].join("\n\n");
