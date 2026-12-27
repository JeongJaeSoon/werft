/**
 * Whether a follow-up that is due wakes a turn. `record`: its pass reads and
 * judges each due one as it would and writes nothing, the judgment in its log
 * alone. Until it is `on`, no turn is given the follow-up tool, a set is
 * refused, a turn's engine is told that it cannot come back at a set time, and
 * no screen names one: a promise nobody keeps is not shown.
 *
 * The release that turns it `on` says in its upgrade notes how far back it may
 * be rolled: a build that does not know `asker_gone` cannot answer a list with
 * a follow-up that ended so (the gates in `upgrade-compose.mdx`).
 */
export const FOLLOW_UP_WAKING: "record" | "on" = "record";
