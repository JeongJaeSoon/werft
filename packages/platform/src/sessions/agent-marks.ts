// What the platform writes into a session of another agent is kept with a mark
// for the agent, not its name: whoever reads the text is told the name, as it
// stands when they read it, or that they are not told it.

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const MARK = new RegExp(`⟨agent:(${UUID})⟩`, "g");

/** Stands for an agent in a text that is kept. */
export const agentMark = (agentId: string): string =>
  `⟨agent:${agentId.toLowerCase()}⟩`;

export const marksAgents = (text: string): boolean => text.search(MARK) !== -1;

/** What stands for an agent the reader of a text is not told of. */
export const UNTOLD_AGENT = "an agent not named here";

/** An agent's name as others are told it, quoted: whoever runs it chose it. */
export const quotedAgent = (name: string | null): string =>
  name === null ? "an agent that is gone" : JSON.stringify(name);

/** The text with each mark in the words `told` has for its agent, if any. */
export const withAgentsTold = (
  text: string,
  told: (agentId: string) => string | undefined = () => undefined,
): string =>
  text.replace(MARK, (_, agentId: string) => told(agentId) ?? UNTOLD_AGENT);
