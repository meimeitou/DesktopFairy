import { describe, expect, it } from "vitest";
import { dropdownBounds } from "./dropdownBounds";

const viewport = { width: 800, height: 520 };
const anchor = { left: 610, right: 790, width: 180, top: 60, bottom: 92 };

describe("dropdownBounds", () => {
  it("matches the trigger and leaves a gap below", () => {
    expect(dropdownBounds(anchor, viewport, { maxHeight: 240 })).toEqual({
      left: 610, width: 180, top: 96, bottom: undefined, maxHeight: 240,
    });
  });

  it("flips near the bottom and slides a wide panel away from the right edge", () => {
    const low = { ...anchor, top: 410, bottom: 442 };
    expect(dropdownBounds(low, viewport, { width: 320, prefer: "below" })).toMatchObject({
      left: 472, width: 320, bottom: 114, maxHeight: 398,
    });
  });

  it("fits a panel even when the available space is smaller than a typical list", () => {
    const small = { width: 190, height: 180 };
    const spot = { ...anchor, left: 6, right: 96, width: 90 };
    expect(dropdownBounds(spot, small, { minWidth: 260, align: "end" })).toMatchObject({
      left: 8, width: 174, top: 96, maxHeight: 76,
    });
  });

  it("keeps the preferred direction if the full panel fits", () => {
    const mid = { ...anchor, top: 210, bottom: 242 };
    expect(dropdownBounds(mid, viewport, { prefer: "above", maxHeight: 180, gap: 8 }).bottom).toBe(318);
    expect(dropdownBounds(mid, viewport, { prefer: "above", maxHeight: 250, gap: 8 }).top).toBe(250);
  });
});
