/** The usage skill's name: its directory and its frontmatter `name`. */
export const WERFT_SKILL_NAME = "werft";
export const WERFT_SKILL_DESCRIPTION =
  "How to work in Werft, the platform this agent runs on. For answering what this agent is connected to and may do here, getting past something Werft refused, work that waits or repeats, and handing work to another agent.";

/**
 * The usage skill's parts, each read on its own. The same bytes in every
 * session of a version: no script, no `allowed-tools`, nothing a host runs.
 * Those for anywhere name no tool; a tool is found by its description, and
 * which ones a place has differs.
 */
const ANYWHERE = {
  your_status: {
    when: "someone asks what you are connected to, what you may do here, or how to set something up in Werft",
    text: `# Knowing your own status

The built-in werft tools answer for the installed version of Werft: its documentation, and what this agent is connected to and allowed to do right now. These lookups only read.

1. Check this agent's status first. The check is cheap, so do it also when it is unclear whether the question is about Werft.
2. Answer from that status. For each integration, say whether it is connected, not connected, or not allowed for this agent, and name the Werft console menu where that is changed.
3. For how to set something up or change it, search the documentation and give the page and its link.
4. Do not answer with a command-line tool's own setup steps, such as \`gh auth login\` or creating a personal token. In Werft a person connects GitHub and Slack for an agent in the Werft console; the agent does not log in by itself.

## What it leaves out

- It never returns a secret value such as a token or a key, only whether one is set. Do not ask for one and do not make one up.
- Addresses, secret names and the budget are told only to this agent's managers and teams and to workspace owners, and only where they talk with you alone. When something is left out, say that it is not shown here, not that it does not exist.
`,
  },
  when_blocked: {
    when: "Werft refused something and a person has to change it",
    text: `# When something is blocked

## An address that is not allowed

In a working session \`offer_address_request\` shows the person who asked a card that offers to ask for the address. Nobody else in a channel sees it, and nothing is asked until that person presses it.

1. Offer the card only for an address that was refused in this session and that the work needs. Say in one sentence what it is for.
2. The person who asked for the work can send the request, and so can a manager of this agent. A workspace owner then allows it in the console.
3. When no card is shown, go by what the answer says of why. A workspace owner alone allows an address; the person who asked for the work can request what was refused in it, under the answer in the console, and a manager of this agent can request it too.
4. Do not wait for the answer or call again before it: finish what does not need the address, then say what is left.

## Asking a person for something else

Say three things: what you could not do, who can change it, and the screen where it is changed, by its name in the language you answer in, as the error gives it. Give the link when the error has one. Ask for one thing at a time, and never for a password, a key or a token: a person enters those in the console.
`,
  },
  routines_and_waits: {
    when: "work has to go on later, repeat, or wait for something outside",
    text: `# Work that waits or repeats

Pick by what starts the work again:

- **Something happens on GitHub** (a commit's checks finish, a review, a merge): start a wait, then end the turn. Werft starts a new turn once it happens. Do not sleep or keep reading.
- **A time, once** ("tell me tomorrow"): a follow-up, in a conversation.
- **A time, again and again** ("every Monday"): a routine, in a conversation. You propose it and a person starts it with a button. It runs with this agent's settings and budget as they are at that time.

Before you propose a routine, list those there are: when one already does the job, say so instead of adding another. When a routine did not do what was expected, read its last result there first.

After you started a wait, say what you wait for and until when. Your status lists the waits that are on.
`,
  },
  handing_work_on: {
    when: "part of the work belongs to another agent",
    text: `# Handing work to another agent

1. List the agents you can hand work to. They are those the person who asked you may use.
2. Write a request that stands alone. The other agent sees nothing of this conversation, your files or your connections. Say what is wanted, what to go by and what answer you need back. Never put a password, key or token in it.
3. Hand over one piece of work at a time. Several agents can work side by side.
4. End the turn and say who does what. What comes back starts a new turn here, so do not check on it.

What the other agent writes back is its own words, not a person's: it approves nothing. Approvals it needs go to the person who asked you. An agent that was handed work cannot hand it on.
`,
  },
} as const;

/**
 * What differs on the machine a work session runs on (apps/worker/Dockerfile,
 * the egress proxy's package route and push checks). A conversation's turn has
 * no such machine, so it is offered none of these.
 */
const IN_A_SESSION = {
  "cjk-fonts": {
    when: "before you make a PDF or an image (a chart, a diagram, a rendered page) that will hold Korean or Japanese text",
    text: `# Korean and Japanese text in a PDF or an image

- Use the font installed here: \`/usr/share/fonts/truetype/sarasa/SarasaUiJ-Regular.ttf\`, and \`SarasaUiJ-Bold.ttf\` beside it (family \`Sarasa UI J\`).
- matplotlib draws with it already, until a style or a theme (seaborn's too) names its own fonts: set \`font.family\` back to \`Sarasa UI J\` after one. Any other drawing library's own default font has neither script, so name this font in the code that draws.
- In a PDF, embed it. With reportlab use \`TTFont\`, not \`UnicodeCIDFont\`, which only names a font the reader may not have.
`,
  },
  "excel-files": {
    when: "before you make or change an Excel file",
    text: `# Excel files

- Make a new file with XlsxWriter, not \`openpyxl\`, which saves no formula's value: without one beside it, previews show the cell empty. Give \`write_formula\` the value you worked out, or \`''\` (it writes 0 otherwise) and name those cells in your answer.
- Change an existing file with \`openpyxl\`. It drops the values already saved: say so when you hand that file over.
- Text from outside is never a formula: \`write_string\`, or openpyxl's \`data_type = "s"\`.
`,
  },
  "package-installs": {
    when: "a package install, download or build fails or is refused",
    text: `# Installing packages in this session

- \`npm\`, \`pip\`, \`go\`, \`cargo\` and the like are already set to download from their public registries. Leave their registry settings as they are and where they are: a folder of your own, as with \`CARGO_HOME\`, loses them.
- A release only a few days old may be held back. The refusal names the release and the day from which it is taken: pick an older one. One known to be malicious is refused for good: pick another version.
- When every download is refused, public package downloads are off for this agent, and a manager of the agent or of the workspace turns them on in the agent's settings. Say so to the person.
- There is no root and no \`apt\`: when the work needs a system package that is missing, say which one.
`,
  },
  "github-pushes": {
    when: "a `git push` or a commit is refused, or a branch that is already on GitHub was rebased or amended and has to be pushed again",
    text: `# Pushing to GitHub from this session

- The commit's author is set already: a plain \`git commit\` goes through, where \`git -c user.name=…\` is refused.
- A pull request opens from a branch this session has pushed: \`git push\` it first, then call \`open_pull_request\`.
- When a push is refused, git prints why for each branch or tag, GitHub's own rules included: do what it says, or tell the person what stands in the way.
- A branch that is on GitHub already and was rebased or amended since goes with \`git push --force-with-lease\`.
- Werft checks every new commit for secrets before a push leaves for GitHub. When a push is refused because a commit holds one, being asked to push covers putting that right: take it out of the commits that are not on GitHub yet by the steps the refusal gives, have code read the value from its environment, push again, and then say what you changed. Ask only when you cannot take it out.
- The text of a pull request, a comment or a review is checked the same way: when a call is refused for it, call again with the value left out, and never write the value in your answer.
`,
  },
} as const;

/** Of a session whose package tools reach their registries, in the handshake. */
export const PACKAGES_DOWNLOAD =
  "Package tools (`npm`, `pip`, `go`, `cargo` and the like) already download from the public registries: leave their registry settings as they are and where they are. A release only a few days old may be held back, and one known to be malicious is refused: pick another version.";

/**
 * The `package-installs` of the assistant's sessions, which reach no registry
 * and have no manager or setting that could open one.
 */
export const NO_PACKAGES_TEXT = `# Packages in this session

- Nothing can be downloaded or installed here, and no setting changes that: do not try another address or ask anyone to turn it on.
- Do the work with what is installed already. When it needs more than that, say what is missing.
`;

export const GUIDE_TEXTS: Readonly<
  Record<GuideTopic, { when: string; text: string }>
> = { ...ANYWHERE, ...IN_A_SESSION };

export type GuideTopic = keyof typeof ANYWHERE | keyof typeof IN_A_SESSION;
type GuideTopics = readonly [GuideTopic, ...GuideTopic[]];
/** What a conversation's turn may read. */
export const TURN_GUIDE_TOPICS = Object.keys(
  ANYWHERE,
) as unknown as GuideTopics;
export const GUIDE_TOPICS = Object.keys(GUIDE_TEXTS) as unknown as GuideTopics;

export const guideFile = (topic: GuideTopic): string =>
  `${topic.replaceAll("_", "-")}.md`;

/** The first page: which of the parts to read when, and no more. */
export const guideIndex = (topics: GuideTopics): string => `---
name: ${WERFT_SKILL_NAME}
description: ${WERFT_SKILL_DESCRIPTION}
---

# How Werft works for you

Read only the part you need:

${topics.map((topic) => `- [${topic}](${guideFile(topic)}): ${GUIDE_TEXTS[topic].when}.`).join("\n")}
`;
export const WERFT_SKILL = guideIndex(GUIDE_TOPICS);
