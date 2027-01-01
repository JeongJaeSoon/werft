/** A skill of a repository, laid out read-only for the agent to read. */
export type RepositorySkill = {
  name: string;
  /** One line; null for a skill used only when a person names it. */
  description: string | null;
  /** The absolute path of its SKILL.md, with the skill's other files beside it. */
  path: string;
};

/**
 * What one repository of a session says to whoever works in it, as committed
 * on the branch the session was given: its instruction file and its skills.
 * All of it is text to read. None of it is a setting of the engine's.
 */
export type RepositoryGuide = {
  repositoryId: string;
  /** `owner/name`, or the id where the URL says no such thing. */
  name: string;
  commit: string;
  /** The repository the workspace has checked out from the start. */
  own: boolean;
  /** Null when the repository has no instruction file. */
  instructions:
    | { file: string; text: string; path: string }
    | { file: string; leftOut: string }
    | null;
  skills: readonly RepositorySkill[];
  /** What is there but was not handed over, and why. */
  skillsLeftOut: readonly { name: string; because: string }[];
};
