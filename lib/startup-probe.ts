// One measurement of a cold start, printed as JSON and thrown away with the
// process. The point of a child per sample is that a module graph can only be
// loaded once, so anything measuring import cost in-process is measuring a
// cache.

const mode = process.argv[2] ?? "boot";
const entered = performance.now();

let imported = entered;
let called = entered;

if (mode !== "boot") {
	const firefly = await import("firefly-limiter");

	if (mode === "http") {
		await import("firefly-limiter/http");
	}

	imported = performance.now();

	if (mode === "call") {
		const dependency = new firefly.Dependency({
			name: "cold",
			attempts: 3,
			backoff: firefly.exponential({ base: 100, max: 5_000 }),
			shouldRetry: firefly.retryAnything,
			deadline: 1_000,
			breaker: { threshold: 5, resetAfter: 30_000 },
		});

		await dependency.run(async () => 1);
	}

	called = performance.now();
}

process.stdout.write(
	`${JSON.stringify({
		mode,
		// performance.now() is milliseconds since the process started, so these
		// include Node's own boot: the figure a cold start actually pays.
		entered,
		imported,
		called,
		heapUsed: process.memoryUsage().heapUsed,
		timers: process
			.getActiveResourcesInfo()
			.filter((resource) => resource === "Timeout").length,
	})}\n`
);
