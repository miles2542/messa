const origin = performance.timeOrigin;
setTimeout(() => location.reload(), 600);
return { reloading: true, origin };
