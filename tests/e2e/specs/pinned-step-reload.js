const origin = performance.timeOrigin;
// Delay long enough for probe.rs (250 ms poll) to read this step's result before reload clears window.__fmessProbe.
setTimeout(() => location.reload(), 600);
return { reloading: true, origin };
