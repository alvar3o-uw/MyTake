import { expect, test } from "vitest";
import { parseRatingInput } from "../lib/rating-input";

test.each([
  ["", { kind: "blank" }],
  [" \t\n ", { kind: "blank" }],
  ["0", { kind: "valid", tenths: 0 }],
  ["0.0", { kind: "valid", tenths: 0 }],
  ["10", { kind: "valid", tenths: 100 }],
  ["10.0", { kind: "valid", tenths: 100 }],
  ["10.1", { kind: "invalid" }],
  ["9.25", { kind: "invalid" }],
  [".5", { kind: "invalid" }],
  ["5.", { kind: "invalid" }],
  ["-1", { kind: "invalid" }],
  ["abc", { kind: "invalid" }],
  ["09.5", { kind: "valid", tenths: 95 }],
  ["00.0", { kind: "valid", tenths: 0 }],
  [" 9.5 ", { kind: "valid", tenths: 95 }],
  ["9,5", { kind: "invalid" }],
])("parses %j as %j", (text, expected) => {
  expect(parseRatingInput(text)).toEqual(expected);
});
