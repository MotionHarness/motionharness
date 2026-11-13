import { expect, it } from "vitest";
import { inverseLinear, vector } from "../src/studio/canvas-geometry.js";

it("maps screen motion through rotated, nonuniformly scaled parents", () => {
  const parent = { a: 0, b: 2, c: -3, d: 0 };
  const screen = vector(parent, 20, -10);
  const local = vector(inverseLinear(parent), screen.x, screen.y);
  expect(local.x).toBeCloseTo(20); expect(local.y).toBeCloseTo(-10);
  expect(() => inverseLinear({ a: 0, b: 0, c: 1, d: 1 })).toThrow(/singular/);
});
