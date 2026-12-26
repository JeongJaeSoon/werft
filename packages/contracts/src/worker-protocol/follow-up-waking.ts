/**
 * Whether a follow-up that is due wakes a turn. `record`: its pass reads and
 * judges each due one as it would and writes nothing, the judgment in its log
 * alone. Until it is `on`, no turn is given the follow-up tool, a set is
 * refused, a turn's engine is told that it cannot come back at a set time, and
 * no screen names one: a promise nobody keeps is not shown.
 */
export const FOLLOW_UP_WAKING: "record" | "on" = "record";
