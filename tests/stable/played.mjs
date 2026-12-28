// The play of play.mjs from its begin to its end, with something that disturbs it, and what it left.
import { cleanup } from "./support.mjs";
import { COMES_BACK_SLOWLY } from "./system.mjs";
import { play, settled, world } from "./play.mjs";
import { requests, told } from "./told.mjs";

/**
 * How long a play may take before it counts as stuck. Where each program that was killed is back more
 * slowly the play is longer, and more of them are killed in it.
 */
export const PLAY = { timeout: COMES_BACK_SLOWLY ? 480_000 : 240_000 };

/**
 * Plays once in a world of its own. `disturbs` gets it before the first word and answers `{ stop }`, which
 * is waited for at the end and tells how often it did something; null for a play that nothing disturbs.
 */
export async function plays(t, disturbs = null, options) {
  const at = await world(cleanup(t), options);
  // The signal comes at the end of every test: only a play that did not end is stuck.
  let ended = false;
  const stuck = () => {
    if (ended) return;
    t.diagnostic(`It is still at: ${[...at.doing].join(" | ")}`);
    t.diagnostic(
      `The window: ${JSON.stringify(at.states.slice(-4))}, ${at.log.slice(-6).join(" | ")}`,
    );
  };
  t.signal.addEventListener("abort", stuck, { once: true });
  const disturbing = disturbs?.(at);
  let count = 0;
  try {
    await play(at);
  } finally {
    count = await disturbing?.stop();
    ended = true;
  }
  for (const said of at.refused) t.diagnostic(`refused: ${said}`);
  await settled(at);
  const rows = await told(at);
  return { at, rows, count, wrong: requests(at) };
}
