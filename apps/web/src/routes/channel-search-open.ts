/**
 * Whether the switches for the search of public channels show. Searching
 * needs the bot scope `search:read.public`, so they stay hidden while the
 * apps Werft makes do not ask for it. The web takes contracts as types only;
 * a test keeps this equal to the contract's bot scopes.
 */
export const channelSearch = { open: false };
