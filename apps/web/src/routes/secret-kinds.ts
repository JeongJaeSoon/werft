import type { MessageKey } from "../i18n/i18n.tsx";

export type Placement = "bearer" | "basic_password" | "header";

type Kind = {
  readonly label: MessageKey;
  /** What picking it fills in; the rest is typed. */
  readonly name: string;
  readonly address: string;
  readonly placement: Placement;
  /** Where the lines a repository needs go, and the lines. */
  readonly repository?: { readonly file: string; readonly lines: string };
  /** What its variable starts with, for a tool that reads `user:password`. */
  readonly prefix?: string;
};

/** What a secret is registered as. */
export const SECRET_KINDS = {
  other: {
    label: "secrets.form.kind.other",
    name: "",
    address: "",
    placement: "bearer",
  },
  github_npm: {
    label: "secrets.form.kind.githubNpm",
    name: "NODE_AUTH_TOKEN",
    address: "npm.pkg.github.com",
    placement: "bearer",
    repository: {
      file: ".npmrc",
      lines:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: npm fills it in.
        "@OWNER:registry=https://npm.pkg.github.com\n//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}",
    },
  },
  github_rubygems: {
    label: "secrets.form.kind.githubRubygems",
    name: "BUNDLE_RUBYGEMS__PKG__GITHUB__COM",
    address: "rubygems.pkg.github.com",
    placement: "basic_password",
    repository: {
      file: "Gemfile",
      lines:
        'source "https://rubygems.pkg.github.com/OWNER" do\n  gem "GEM"\nend',
    },
    prefix: "werft:werft_fake_",
  },
} as const satisfies Record<string, Kind>;
export type SecretKind = keyof typeof SECRET_KINDS;
