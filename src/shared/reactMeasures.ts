// React 19 dev builds record changed props in User Timing on every render.
// Chromium retains these clones for the lifetime of the window, even after
// React has discarded the original messages. Drain only React's tracks.
export function observeReactMeasures() {
  const names = new Set<string>();
  let count = 0;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (!names.has(entry.name)) {
        const track = (entry as PerformanceMeasure).detail?.devtools;
        if (track?.track !== "Components ⚛" && track?.trackGroup !== "Scheduler ⚛") continue;
        names.add(entry.name);
      }
      count++;
    }
    if (count < 512) return;
    for (const name of names) performance.clearMeasures(name);
    names.clear();
    count = 0;
  });
  observer.observe({ type: "measure", buffered: true });
  return () => observer.disconnect();
}
