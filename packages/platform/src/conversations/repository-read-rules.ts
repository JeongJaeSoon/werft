import type {
  ConversationKind,
  ConversationTurnRequesterKind,
  SlackChannelSharing,
} from "@werft-ai/contracts";
import type { ConversationRepositoryReadRefusal } from "@werft-ai/contracts/repository-reads";

// The pure rules of an agent's repository reads: where a turn may read at
// all, and which paths are never read.

/** What a channel shows of a private repository read on the agent's own. */
export type PrivateRepositoryInChannel = "read" | "refused";

/**
 * Whether an agent's own turn in a channel of this organization reads a
 * private repository. It does: the agent holds the access, as it would for
 * work a person asked of it, and the channel is one it is bound to.
 */
export const PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL: PrivateRepositoryInChannel =
  "read";

export type RepositoryVisibility = "public" | "private";

export type RepositoryReadAudience =
  | { outcome: "read" }
  | { outcome: "refused"; reason: ConversationRepositoryReadRefusal };

/**
 * Whether a turn may read a repository where it is. The agent's own turns in
 * a channel only, as no one asked them: a person's turn, a routine's or a
 * DM's never. A channel another organization shares, or one Slack would not
 * say of, is never read for. A repository known to be private is read as the
 * cell says; one whose visibility is not known is never read.
 */
export function repositoryReadAudience(input: {
  requesterKind: ConversationTurnRequesterKind;
  place: ConversationKind;
  sharing: SlackChannelSharing | null;
  visibility: RepositoryVisibility | null;
  privateInInternalChannel?: PrivateRepositoryInChannel | undefined;
}): RepositoryReadAudience {
  const refused = (reason: ConversationRepositoryReadRefusal) =>
    ({ outcome: "refused", reason }) as const;
  if (input.requesterKind !== "agent") return refused("tool_not_allowed");
  if (input.place !== "channel") return refused("tool_not_allowed");
  if (input.sharing === "external") return refused("external_shared_channel");
  if (input.sharing === null) return refused("audience_unconfirmed");
  if (input.visibility === "public") return { outcome: "read" };
  const cell =
    input.privateInInternalChannel ?? PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL;
  if (input.visibility === "private" && cell === "read") {
    return { outcome: "read" };
  }
  return refused("private_repository");
}

/**
 * Paths never read, whatever the repository or turn: env files, keys,
 * certificates and the stores tools keep credentials in. Matched on the
 * lowercased file name, or on folders anywhere in the path. A name is still
 * listed in a tree or a pull request's files; only its content is not read.
 */
export const REPOSITORY_READ_BLOCKED_PATHS = {
  names: [
    ".env",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".pgpass",
    ".yarnrc.yml",
    ".git-credentials",
    ".htpasswd",
    ".dockercfg",
    ".terraformrc",
    "terraform.rc",
    ".boto",
    ".s3cfg",
    "credentials",
    "credentials.json",
    "kubeconfig",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    ".envrc",
    ".dev.vars",
    "secrets.yml",
    "secrets.yaml",
    "secrets.json",
    "secrets.toml",
    ".vault-token",
    "credentials.toml",
    "credentials.tfrc.json",
    "auth.json",
    ".my.cnf",
    ".mylogin.cnf",
    "_netrc",
    "id_ecdsa_sk",
    "id_ed25519_sk",
    "identity",
    "application_default_credentials.json",
    "kubeconfig.yaml",
  ],
  // Example env files too: they often hold real values.
  namePrefixes: [".env."],
  // A name that starts with the one and ends with the other.
  namePrefixSuffixes: [["gha-creds-", ".json"]],
  nameSuffixes: [
    ".env",
    ".ppk",
    ".kubeconfig",
    ".pem",
    ".key",
    ".p8",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".keytab",
    ".crt",
    ".cer",
    ".der",
    ".ovpn",
    ".kdbx",
    ".tfvars",
    ".tfstate",
    ".tfstate.backup",
  ],
  // Folder runs, matched as consecutive folders of the path.
  folders: [
    [".ssh"],
    [".gnupg"],
    [".aws"],
    [".azure"],
    [".kube"],
    [".docker"],
    [".config", "gcloud"],
    [".config", "gh"],
    [".config", "hub"],
    [".config", "rclone"],
  ],
} as const satisfies {
  names: readonly string[];
  namePrefixes: readonly string[];
  namePrefixSuffixes: readonly (readonly [string, string])[];
  nameSuffixes: readonly string[];
  folders: readonly (readonly string[])[];
};

export function repositoryPathBlocked(path: string): boolean {
  const segments = path.toLowerCase().split("/");
  const name = segments.at(-1) ?? "";
  const blocked = REPOSITORY_READ_BLOCKED_PATHS;
  if ((blocked.names as readonly string[]).includes(name)) return true;
  if (blocked.namePrefixes.some((prefix) => name.startsWith(prefix))) {
    return true;
  }
  if (
    blocked.namePrefixSuffixes.some(
      ([prefix, suffix]) => name.startsWith(prefix) && name.endsWith(suffix),
    )
  ) {
    return true;
  }
  if (blocked.nameSuffixes.some((suffix) => name.endsWith(suffix))) {
    return true;
  }
  const folders = segments.slice(0, -1);
  return blocked.folders.some((run) =>
    folders.some((_, at) =>
      run.every((folder, offset) => folders[at + offset] === folder),
    ),
  );
}

/**
 * A file larger than this is not fetched: GitHub gives a blob whole, so a
 * read answers with its size and kind instead.
 */
export const REPOSITORY_FILE_WHOLE_READ_BYTES = 1_048_576;
/** How far into a file a NUL marks it as not text, as git judges. */
const TEXT_SNIFF_BYTES = 8_000;

export function repositoryFileReadWhole(size: number): boolean {
  return size <= REPOSITORY_FILE_WHOLE_READ_BYTES;
}

export function repositoryFileIsText(bytes: Uint8Array): boolean {
  return !bytes.subarray(0, TEXT_SNIFF_BYTES).includes(0);
}
