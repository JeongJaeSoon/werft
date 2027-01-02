export type Placement = "bearer" | "basic_password" | "header";

/** A service's address, and how its own documents say its key is sent there. */
export type KnownAddress = {
  readonly address: string;
  readonly service: string;
  /** The variable its tools read the key from. */
  readonly name: string;
  readonly placement: Placement;
  readonly header?: string;
  /** What its variable starts with, for a tool that reads `user:password`. */
  readonly prefix?: string;
};

export const KNOWN_ADDRESSES: readonly KnownAddress[] = [
  {
    address: "npm.pkg.github.com",
    service: "GitHub npm",
    name: "NODE_AUTH_TOKEN",
    placement: "bearer",
  },
  {
    address: "rubygems.pkg.github.com",
    service: "GitHub RubyGems",
    name: "BUNDLE_RUBYGEMS__PKG__GITHUB__COM",
    placement: "basic_password",
    prefix: "werft:werft_fake_",
  },
  {
    address: "api.notion.com",
    service: "Notion",
    name: "NOTION_API_KEY",
    placement: "bearer",
  },
  {
    address: "api.linear.app",
    service: "Linear",
    name: "LINEAR_API_KEY",
    placement: "header",
    header: "Authorization",
  },
  {
    address: "sentry.io",
    service: "Sentry",
    name: "SENTRY_AUTH_TOKEN",
    placement: "bearer",
  },
];

/** The ones the text is part of, the one the name is of first. */
export function suggestedFor(text: string, name: string) {
  const query = text.trim().toLowerCase();
  const found = KNOWN_ADDRESSES.filter(
    ({ address, service }) =>
      address !== query &&
      (address.includes(query) || service.toLowerCase().includes(query)),
  );
  return [
    ...found.filter((known) => known.name === name),
    ...found.filter((known) => known.name !== name),
  ];
}
