import { describe, expect, it } from "vitest";
import {
  chatWindowWidthForLayout,
  terminalDrawerShouldOverlay,
} from "./chatLayout";

describe("terminalDrawerShouldOverlay", () => {
  it("keeps the drawer beside a wide terminal", () => {
    expect(terminalDrawerShouldOverlay({
      pageWidth: 1100,
      sidebarCollapsed: false,
      drawerOpen: true,
    })).toBe(false);
  });

  it("overlays the drawer when the terminal would be crushed", () => {
    expect(terminalDrawerShouldOverlay({
      pageWidth: 574,
      sidebarCollapsed: false,
      drawerOpen: true,
    })).toBe(true);
  });

  it("does not overlay a closed drawer", () => {
    expect(terminalDrawerShouldOverlay({
      pageWidth: 574,
      sidebarCollapsed: false,
      drawerOpen: false,
    })).toBe(false);
  });
});

describe("chatWindowWidthForLayout", () => {
  it("widens the window for split view", () => {
    expect(chatWindowWidthForLayout({ split: false })).toBe(0);
    expect(chatWindowWidthForLayout({ split: true })).toBe(1480);
  });
});
