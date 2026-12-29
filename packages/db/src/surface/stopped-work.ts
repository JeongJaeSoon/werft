import { stopsHandedOn } from "../handoffs/index.ts";
import { stopsAccountWaits } from "./connection-wait-rule.ts";

/** What a stop of a session ends beside its turns: work handed on, or waiting. */
export const stopsWork = { ...stopsHandedOn, ...stopsAccountWaits };
