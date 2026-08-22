// Runs rounds of calls in a process of its own and prints what the heap did.
//
// It is a separate process because the allocation benchmark runs V8 with a
// semi-space large enough to keep a whole batch alive, which makes the heap
// size it reports meaningless. Here the heap is Node's own, so the figures are
// the ones a service would see.

import { Dependency, exponential, retryAnything } from "firefly-limiter";

import { collector, quiesce } from "./measure.ts";

const rounds = Number(process.env.ROUNDS ?? 4);
const iterations = Number(process.env.CALLS ?? 200_000);
const collect = collector();

const dependency = new Dependency({
	name: "growth",
	attempts: 3,
	backoff: exponential({ base: 100, max: 5_000 }),
	shouldRetry: retryAnything,
	deadline: 1_000,
	breaker: {
		window: { size: 100, minimumCalls: 20, failureRate: 0.5 },
		resetAfter: 30_000,
	},
	bulkhead: { concurrency: 64, queue: 128 },
	rateLimit: { capacity: 1_000_000, perSecond: 1_000_000 },
});

const work = async (): Promise<number> => 1;
const heap: number[] = [];

for (let round = 0; round <= rounds; round++) {
	for (let i = 0; i < iterations; i++) {
		await dependency.run(work);
	}

	await quiesce(collect);
	heap.push(process.memoryUsage().heapUsed);
}

const settled = heap.slice(1);
const growth = (settled[settled.length - 1] ?? 0) - (settled[0] ?? 0);

process.stdout.write(
	`${JSON.stringify({
		rounds,
		iterations,
		heap,
		growth,
		perCall: growth / (iterations * (settled.length - 1)),
		health: dependency.health(),
	})}\n`
);
