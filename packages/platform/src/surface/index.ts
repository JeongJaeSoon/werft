// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export {
  type ChannelSharingNow,
  channelSharingNow,
  type HeardChannel,
} from "./channel-sharing-now.ts";
export {
  type InboundContext,
  inboundHandling,
  type LifecycleStop,
  lifecycleStopOf,
} from "./inbound-handling.ts";
export type { WatchedChannel } from "./surface-binding-service.ts";
