/** Only interactive local shells are unavailable. Local files and ordinary chat remain available. */
export function canOpenTerminal(hostId = "local") {
  return hostId !== "local" || typeof window === "undefined" || !window.electronAPI?.isWindows;
}
