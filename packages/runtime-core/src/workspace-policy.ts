import policyFile from "./workspace-policy.json" with { type: "json" };

/**
 * What a session needs to make a pull request, decided without asking a
 * person, for every engine: file edits under its own workspace and the local
 * git, read and test commands. Each engine turns it into its own rule form
 * (the Claude adapter's permission rules).
 *
 * The lists live in `workspace-policy.json`: adding a command to allow or a
 * pattern to ask is an edit of that file. Patterns are the Claude rule
 * syntax: `*` matches any run of characters, spaces included. What the
 * lists mean, which the file cannot say, is here.
 */
export type WorkspacePolicy = {
  /**
   * File name parts that mark a secret. A command line is matched by text,
   * so this list is what `git add` and `git commit` are checked against;
   * keep it in step with `sensitiveEditPaths`.
   */
  secretNameParts: string[];
  /**
   * Edits under the workspace that still go to a person. `.claude/` and
   * `.mcp.json` are left to the engine's own check, as `.vscode/` is: it
   * asks a person, and in auto its classifier judges the write.
   */
  sensitiveEditPaths: string[];
  git: {
    /**
     * Whole programs, `git` and `gh`: a session that makes a pull request
     * runs many shapes of them, and a compound read such as
     * `git remote -v | sed ... ; git branch -a` needs every part allowed.
     * What stops harm is not this list but the boundaries behind it: the
     * workspace container, the egress authorizer (push target, token
     * scope) and the branch protection on GitHub.
     */
    allow: string[];
    /**
     * Shapes carved out of the allow that still reach a person: a file
     * written or a program run through an option, another repository
     * than the workspace's, a forced add, the usual spellings of a push that
     * can drop commits the remote has, and `gh`'s credential commands.
     * An option can come after the operands, so each is matched anywhere
     * in the line. Rare spellings of a push (`--forc`, `git send-pack`) are
     * not caught: GitHub's rules are what hold a branch. A shape that would
     * end in `:*` ends in `:**`, as the engine reads the first as a prefix.
     */
    ask: string[];
    /**
     * `git commit <path>` commits that file's current content without an
     * add, so each of these asks when a secret name is on the line.
     */
    askWhenSecretNamed: string[];
  };
  /**
   * Readers an engine does not run unasked on its own (`sed`, which can
   * also write). `ask` carves the writing forms out: `sed -i` edits a file
   * in place.
   */
  read: {
    allow: string[];
    ask: string[];
    /**
     * The usual one-letter flags that can come before `i` in a bundled
     * `sed -ni` or `-nEi`: one or two of them, then `i`.
     */
    inPlaceLetters: string;
    /**
     * What can come right before a `w` (write a file) or `e` (run a
     * command) in a sed script: a line number, `$`, or the `/` that ends
     * an `s///` or an address. Three or more bundled flags before `i`
     * (`-nEri`) are not caught, and `e` after a bare command letter is
     * not either; the container is what holds those.
     */
    addressChars: string;
  };
  fs: {
    /**
     * The file commands of ordinary work in a checkout (`mkdir`, `touch`,
     * `cp`, `mv`, `rm`). A path that leaves the workspace still asks, and
     * so does one under `.git` or `.claude`.
     */
    allow: string[];
    ask: string[];
    /**
     * A copy or a move gives a secret another name, which the readers'
     * name match would then miss, so these ask when a secret name is on
     * the line.
     */
    askWhenSecretNamed: string[];
  };
  /**
   * Plain readers (`ls`, `cat`, `grep`, `git remote -v`, `find`, ...) are not
   * listed in an allow: the engines run those unasked on their own. What they
   * do not see is that `.env` is a secret, so the readers of file content ask
   * when a secret's name is on the line. By name only: `cat .e*`,
   * `grep -r . .` and a symlink named innocently get past it. The container
   * and the egress proxy are what hold the content in.
   */
  secretRead: {
    readers: string[];
    /**
     * The readers whose operands are files and nothing else. The others take
     * a text or a script too, where `process.env.test` is code.
     */
    openers: string[];
    /** Git verbs that print file content: `git show HEAD:.env`. */
    gitReaders: string[];
    /**
     * Where a file name begins in a command line: the first operand, or
     * after one of these. Matching them anywhere would ask for
     * `process.env` and `src/credentials.ts`, which are code and not
     * secrets. `-f` and `-<letter>f` are a pattern file named right after
     * the flag (`grep -f.env`, `grep -nf.env`).
     */
    nameStarts: string[];
    /** The usual one-letter flags that can come before `f` or `uu`. */
    clusterLetters: string;
    /** Matched where the name ends, so `object.keys.ts` is not a key. */
    extensions: string[];
    extensionEnds: string[];
    /** Name parts that are code as often as secrets; see `extraNames`. */
    notAReadName: string[];
    /**
     * Names matched from where they begin, beside the secret parts. Only
     * the JSON key files, as in `sensitiveEditPaths`: `service-account.ts`
     * is code.
     */
    extraNames: string[];
  };
  /**
   * `rg` skips hidden files (dotenv files among them) unless told not to,
   * and `-uu` turns that off. It can be spelled `-uu`, `-nuu`, `-u -u` or
   * `-unu`, so any flag that starts with `-u` asks, and so does one letter
   * then `uu`. A `u` in the middle of a longer cluster (`-nunu`, `-ninuu`)
   * is not caught.
   */
  rgHidden: { ask: string[]; letterBeforeUU: string };
  dev: {
    /** Test and script runners; the workspace's own code runs through them. */
    commands: string[];
    /** Ways those runners are pointed at code or a shell outside it. */
    ask: string[];
  };
  /**
   * A shell started on a command line of its own (`bash -c '…'`, `sh` fed
   * from a pipe or a here-document, `eval`). The engine matches its rules
   * against the outer command, so a refused line wrapped this way would pass
   * the deny rules; the Claude adapter refuses the wrapper itself. The same
   * command written without the wrapper does the same work.
   */
  shellWrappers: string[];
  /**
   * The only allowed programs in auto mode: one whose shapes carved out of
   * the allow are all refused. Every other allowed program has a shape a
   * person or the classifier judges, and the rule syntax cannot carve a
   * flag out of an allow, so in auto that program goes to the classifier.
   */
  autoShellAllow: string[];
  /**
   * How the Claude adapter reads `refused.envFile*` in auto mode, where a
   * sample is no reason to ask a person. Outside auto the whole pattern asks.
   */
  autoEnvFiles: {
    /**
     * Names that ask nothing by themselves. A longer one that ends as one
     * does is a sample too (`.env.prod.example`): the last word decides.
     */
    samples: string[];
    /** Names that start so ask, whatever their last word is. */
    starts: string[];
    /**
     * Code that reads as a longer name of `refused.envFile`: a file rule
     * leaves these out, since the engine also holds a command's operands
     * (`git diff -G process.env.test`) against it.
     */
    codeNames: string[];
    /**
     * What joins a refused name's word (`heldEnvWords`) to one before it: a
     * name that ends in both asks (`.env.acme-prod`).
     */
    joiners: string[];
    /** The other ends that ask, in a shell line and of the Read tool. */
    ends: string[];
    /**
     * What the shell completes a line with (`\*` is a literal star). A line
     * with one anywhere asks as it does outside auto, whatever name it holds.
     */
    expansions: string[];
  };
  /**
   * What the Claude adapter refuses outright instead of asking: a key or
   * certificate written, a secret read or copied by its name, git's config
   * changed, and `gh`'s credential, extension and download commands. Every
   * entry here is also in the list above it, which other engines read whole.
   */
  refused: {
    /** A subset of `git.ask`. */
    gitShapes: string[];
    /** A subset of `sensitiveEditPaths`. */
    editPaths: string[];
    /**
     * The one secret name part whose sample files (`.env.example`) share
     * its spelling. The shell rule syntax has no "but not", so only the
     * exact name and the exact `envSecretNames` are refused; any other name
     * that starts with it asks, or in auto goes by `autoEnvFiles`.
     */
    envFile: string;
    envSecretNames: string[];
  };
};

type Shape = "list" | "text" | { [key: string]: Shape };

const SHAPE = {
  secretNameParts: "list",
  sensitiveEditPaths: "list",
  git: { allow: "list", ask: "list", askWhenSecretNamed: "list" },
  read: {
    allow: "list",
    ask: "list",
    inPlaceLetters: "text",
    addressChars: "text",
  },
  fs: { allow: "list", ask: "list", askWhenSecretNamed: "list" },
  secretRead: {
    readers: "list",
    openers: "list",
    gitReaders: "list",
    nameStarts: "list",
    clusterLetters: "text",
    extensions: "list",
    extensionEnds: "list",
    notAReadName: "list",
    extraNames: "list",
  },
  rgHidden: { ask: "list", letterBeforeUU: "text" },
  dev: { commands: "list", ask: "list" },
  shellWrappers: "list",
  autoShellAllow: "list",
  autoEnvFiles: {
    samples: "list",
    starts: "list",
    codeNames: "list",
    joiners: "list",
    ends: "list",
    expansions: "list",
  },
  refused: {
    gitShapes: "list",
    editPaths: "list",
    envFile: "text",
    envSecretNames: "list",
  },
} as const satisfies Shape;

/**
 * Every key the shape names and no other. A list that guards something is
 * never empty and holds no empty pattern: an emptied one is an error, not a
 * guard quietly dropped.
 */
function check(value: unknown, shape: Shape, prefix: string): void {
  const path = prefix.replace(/\.$/, "");
  if (shape === "text") {
    if (typeof value !== "string" || value === "") {
      throw new Error(`workspace policy ${path} must be a non-empty string`);
    }
    return;
  }
  if (shape === "list") {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.some((entry) => typeof entry !== "string" || entry === "")
    ) {
      throw new Error(
        `workspace policy ${path} must be a non-empty list of non-empty strings`,
      );
    }
    return;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`workspace policy ${path || "file"} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!(key in shape)) {
      throw new Error(`workspace policy has an unknown key ${prefix}${key}`);
    }
  }
  for (const [key, inner] of Object.entries(shape)) {
    check((value as Record<string, unknown>)[key], inner, `${prefix}${key}.`);
  }
}

export function parseWorkspacePolicy(value: unknown): WorkspacePolicy {
  check(value, SHAPE, "");
  return value as WorkspacePolicy;
}

export const WORKSPACE_POLICY: WorkspacePolicy =
  parseWorkspacePolicy(policyFile);

/**
 * The word after `refused.envFile` in each refused name (`prod`). A longer
 * name that ends in one (`.env.acme-prod`) is a person's to open.
 */
export function heldEnvWords(): string[] {
  const { envFile, envSecretNames } = WORKSPACE_POLICY.refused;
  return envSecretNames
    .filter((name) => !name.includes("*"))
    .map((name) => name.slice(`${envFile}.`.length));
}

/**
 * The names a session never reads a file by, in whatever directory; `*` is
 * any run of characters within one name.
 */
export function refusedReadNames(): string[] {
  const { refused, secretNameParts, secretRead: read } = WORKSPACE_POLICY;
  return [
    refused.envFile,
    ...refused.envSecretNames,
    ...[
      ...secretNameParts.filter(
        (part) =>
          part !== refused.envFile &&
          !read.notAReadName.includes(part) &&
          !read.extensions.includes(part),
      ),
      ...read.extraNames,
    ].map((name) => `${name}*`),
    ...read.extensions.map((extension) => `*${extension}`),
  ];
}
