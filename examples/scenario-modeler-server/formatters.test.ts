import { expect, it } from "bun:test";
import { formatCurrency } from "./src/lib/formatters.ts";

it.each([
  [0, "$0"],
  [500, "$500"],
  [1_000, "$1K"],
  [50_000, "$50K"],
  [63_400, "$63.4K"],
  [100_000, "$100K"],
  [410_410, "$410K"],
  [600_000, "$600K"],
  [-120_000, "-$120K"],
  [999_700, "$1M"],
  [1_000_000, "$1M"],
  [1_200_000, "$1.2M"],
  [2_352_271, "$2.35M"],
  [20_000_000, "$20M"],
])("formats %d as %s", (amount, text) => {
  expect(formatCurrency(amount)).toBe(text);
});

it("keeps every digit of whole thousands from $100K to $999K", () => {
  for (let thousands = 100; thousands < 1_000; thousands++) {
    expect(formatCurrency(thousands * 1_000)).toBe(`$${thousands}K`);
  }
});
