// The two maps of a plan, its steps and its features, from one state to the next (docs/desktop.md
// 11.3, 11.4 and 11.6): a step keeps its row, and near and far do not change to and fro.
import type { Plan } from "../../shared/plan.ts";
import { depth, far, NEAR_AGAIN, type Depth } from "./map/far.ts";
import { layout } from "./map/layout.ts";
import type { Layout, Rows, View } from "./map/shape.ts";

export interface Sight {
  /** The one that is shown when the person looks at the map as a whole. */
  standing: Depth;
  near: Layout;
  far: Layout;
}

export class Maps {
  #plan: Plan | null = null;
  #view: View | null = null;
  #sight: Sight | null = null;
  #rows: { near?: Rows; far?: Rows } = {};

  /** Both maps. The same plan in the same window is the same answer. */
  see(plan: Plan, view: View): Sight {
    if (this.#sight && plan === this.#plan && view === this.#view) return this.#sight;
    // Another plan has nothing to keep.
    const same = this.#plan?.id === plan.id;
    if (!same) this.#rows = {};
    const near = layout(plan, { ...view, rows: this.#rows.near });
    const afar = far(plan, { ...view, rows: this.#rows.far });
    this.#rows = { near: near.rows, far: afar.rows };
    // The panel of the requests comes and goes with each of them: it moves the steps, and does not
    // turn them into features (11.3). Whoever has room beside it has room without it.
    const { fit } =
      view.panel && near.fit < NEAR_AGAIN
        ? layout(plan, { ...view, panel: false, rows: near.rows })
        : near;
    const standing = depth(fit, same && this.#sight ? this.#sight.standing : null);
    this.#plan = plan;
    this.#view = view;
    this.#sight = { standing, near, far: afar };
    return this.#sight;
  }
}
