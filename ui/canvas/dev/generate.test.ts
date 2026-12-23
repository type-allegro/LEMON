import { describe, expect, it } from "vitest";
import { cardData, connectionIssue, indexBlueprint } from "../model";
import { cardNode } from "../geometry";
import type { Blueprint } from "../../contract";
import { generate } from "./generate";

describe("generated blueprints", () => {
  for (const count of [100, 1000]) {
    describe(`${count} nodes`, () => {
      const { blueprint, evaluation, focus } = generate(count);

      it("has exactly the requested number of unique nodes, edges and items", () => {
        expect(blueprint.nodes).toHaveLength(count);
        const ids = [
          ...blueprint.nodes.map((n) => n.id),
          ...blueprint.edges.map((e) => e.id),
          ...blueprint.items.map((i) => i.id),
          ...blueprint.records.map((r) => r.id),
        ];
        expect(new Set(ids).size).toBe(ids.length);
        expect(blueprint.edges.length).toBeGreaterThan(count / 2);
      });

      it("uses every node kind with finite positions", () => {
        expect(new Set(blueprint.nodes.map((n) => n.kind))).toEqual(
          new Set(["source", "resolver", "gallery", "check", "feature"]),
        );
        for (const n of blueprint.nodes) expect(Number.isFinite(n.x + n.y)).toBe(true);
      });

      it("accepts every edge when connected one by one, so ports are typed and acyclic", () => {
        let built: Blueprint = { ...blueprint, edges: [] };
        for (const e of blueprint.edges) {
          const issue = connectionIssue(indexBlueprint(built), {
            source: e.from,
            sourceHandle: e.out,
            target: e.to,
            targetHandle: e.inlet,
          });
          expect(issue, e.id).toBeNull();
          built = { ...built, edges: [...built.edges, e] };
        }
      });

      it("keeps cards from overlapping", () => {
        const index = indexBlueprint(blueprint);
        const boxes = cardData(blueprint, index, evaluation, focus, false).map(cardNode);
        const sorted = boxes.toSorted((a, b) => a.position.x - b.position.x);
        for (let i = 0; i < sorted.length; i++)
          for (let j = i + 1; j < sorted.length; j++) {
            const a = sorted[i]!;
            const b = sorted[j]!;
            if (b.position.x >= a.position.x + a.width!) break;
            const apart =
              b.position.y >= a.position.y + a.height! || a.position.y >= b.position.y + b.height!;
            expect(apart, `${a.id} and ${b.id}`).toBe(true);
          }
      });

      it("evaluates one focused resolver and is deterministic", () => {
        expect(evaluation.groups.length).toBeGreaterThan(0);
        expect(blueprint.nodes.find((n) => n.id === focus)?.kind).toBe("resolver");
        expect(generate(count)).toEqual({ blueprint, evaluation, focus });
      });
    });
  }
});
