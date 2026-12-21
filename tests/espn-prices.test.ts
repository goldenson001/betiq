import { expect, test } from "bun:test";
import { americanToDecimal } from "../src/lib/scrapers/espn-prices";

test("ESPN numeric and nested draw odds are equivalent", () => {
  expect(americanToDecimal(275)).toBe(3.75);
  expect(americanToDecimal({ moneyLine: 275 })).toBe(3.75);
  expect(americanToDecimal({ moneyLine: 320 })).toBe(4.2);
});
test("quoted home and away prices convert correctly", () => {
  expect(americanToDecimal(105)).toBe(2.05);
  expect(americanToDecimal(240)).toBe(3.4);
  expect(americanToDecimal(-175)).toBeCloseTo(1.57142857);
});
test("malformed or missing values fail closed", () => {
  for (const value of [null, undefined, {}, {moneyLine:"275"}, [], "275", 0, 3.75, NaN, Infinity]) {
    expect(americanToDecimal(value)).toBeNull();
  }
});
