/** The usage skill's name: its directory and its frontmatter `name`. */
export const WERFT_SKILL_NAME = "werft";
export const WERFT_SKILL_DESCRIPTION =
  "How to work in Werft, the platform this agent runs on. For answering what this agent is connected to and may do here, getting past something Werft refused, work that waits or repeats, and handing work to another agent.";

/**
 * The usage skill's parts, each read on its own. The same bytes in every
 * session of a version: no script, no `allowed-tools`, nothing a host runs.
 * They name no tool; a tool is found by its description, and which ones a
 * place has differs.
 */
export const GUIDE_TEXTS = {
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
} as const satisfies Record<string, { when: string; text: string }>;

export type GuideTopic = keyof typeof GUIDE_TEXTS;
export const GUIDE_TOPICS = Object.keys(GUIDE_TEXTS) as [
  GuideTopic,
  ...GuideTopic[],
];

export const guideFile = (topic: GuideTopic): string =>
  `${topic.replaceAll("_", "-")}.md`;

/** The first page: which part to read when, and no more. */
export const WERFT_SKILL = `---
name: ${WERFT_SKILL_NAME}
description: ${WERFT_SKILL_DESCRIPTION}
---

# How Werft works for you

Read only the part you need:

${GUIDE_TOPICS.map((topic) => `- [${topic}](${guideFile(topic)}): ${GUIDE_TEXTS[topic].when}.`).join("\n")}
`;
