// What the process is holding open when nothing is happening.
//
// Every schedule here is minutes long, and none of it is a timer: the policies
// read the clock when a call arrives instead of arming something to wake up.
// A library that gets this wrong keeps a container awake and a laptop's fan on.

import { setTimeout as sleep } from "node:timers/promises";

import {
	CircuitOpenError,
	Dependency,
	type DependencyOptions,
	TimeoutError,
	constant,
	exponential,
	retryAnything,
} from "firefly-limiter";

import { budgets } from "../lib/budgets.ts";
import { host, runtime, subject } from "../lib/host.ts";
import { Report } from "../lib/report.ts";

const budget = budgets("idle");

const report = new Report(
	"Idle cost",
	"With a dependency built and calls finished, what is still on the event loop?"
);

report.fact("Host", host());
report.fact("Runtime", runtime());
report.fact("Subject", subject());
report.fact(
	"Method",
	"process.getActiveResourcesInfo() after each scenario has settled, with one turn of the loop in between"
);

const table = report.section("Handles held once the calls have settled", [
	"Scenario",
	"Longest schedule involved",
	"Timers held",
	"Other handles",
]);

const highest = { timers: 0, handles: 0 };

/** Everything the process holds because it is a process, rather than because
 * of anything this package did. */
const ignored = new Set([
	"TTYWrap",
	"FileHandle",
	"FSReqPromise",
	"Immediate",
	"ProcessWrap",
	"PipeWrap",
	"Timeout",
]);

await scenario("Nothing but the import", "-", async () => {});

await scenario("A dependency, constructed", "5 min backoff, 30 s breaker", async () => {
	build();
});

await scenario("One call that succeeded", "5 min backoff", async () => {
	await build().run(async () => 1);
});

await scenario("A call that retried twice, then succeeded", "5 min backoff", async () => {
	let attempts = 0;

	await build({ backoff: constant(5, { jitter: "none" }) }).run(async () => {
		if (++attempts < 3) {
			throw new Error("not yet");
		}

		return attempts;
	});
});

await scenario("A call that ran out of deadline", "20 ms deadline", async () => {
	const dependency = build({ attempts: 1, deadline: 20 });

	await dependency.run(hangs).catch(expect(TimeoutError));
});

await scenario("A hedged call, one branch abandoned", "10 ms hedge delay", async () => {
	const dependency = build({
		attempts: 1,
		hedge: { attempts: 3, delay: 10 },
	});

	await dependency.run(async (signal) => {
		await sleep(30, undefined, { signal });
		return 1;
	});
});

await scenario("A breaker that is open, waiting to reset", "30 s reset window", async () => {
	const dependency = build({
		attempts: 1,
		breaker: { threshold: 2, resetAfter: 30_000 },
	});

	for (let i = 0; i < 3; i++) {
		await dependency.run(fails).catch(() => undefined);
	}

	if (dependency.health().circuit !== "open") {
		throw new Error("the breaker was expected to be open");
	}

	await dependency.run(fails).catch(expect(CircuitOpenError));
});

await scenario("A bucket that has been emptied and refilled", "2 tokens per second", async () => {
	const dependency = build({
		attempts: 1,
		rateLimit: { capacity: 2, perSecond: 100 },
	});

	await Promise.all(Array.from({ length: 6 }, () => dependency.run(async () => 1)));
});

await scenario("A queue that filled, drained and timed out", "50 ms queue timeout", async () => {
	const dependency = build({
		attempts: 1,
		deadline: 200,
		bulkhead: { concurrency: 2, queue: 4, queueTimeout: 50 },
	});

	await Promise.all(
		Array.from({ length: 10 }, () =>
			dependency
				.run(async () => {
					await sleep(20);
					return 1;
				})
				.catch(() => undefined)
		)
	);
});

await scenario("Half a second of nothing at all", "5 min backoff, 30 s breaker", async () => {
	const dependency = build();

	await dependency.run(async () => 1);
	await sleep(500);
});

report.gate("Timers held while idle", highest.timers, budget.timers);
report.gate("Other handles held while idle", highest.handles, budget.handles);

process.exitCode = report.finish();

function build(extra: Partial<DependencyOptions> = {}): Dependency {
	return new Dependency({
		name: "idle",
		attempts: 3,
		backoff: exponential({ base: 1_000, max: 300_000 }),
		shouldRetry: retryAnything,
		deadline: 1_000,
		breaker: { threshold: 5, resetAfter: 30_000 },
		...extra,
	});
}

async function scenario(
	name: string,
	schedule: string,
	run: () => Promise<void>
): Promise<void> {
	await run();

	// One turn of the loop, so a timer that is on its way out has gone.
	await sleep(1);

	const resources = process.getActiveResourcesInfo();
	const timers = resources.filter((resource) => resource === "Timeout").length;
	const others = resources.filter((resource) => !ignored.has(resource)).length;

	highest.timers = Math.max(highest.timers, timers);
	highest.handles = Math.max(highest.handles, others);

	table.row([name, schedule, timers, others]);
}

function expect(type: abstract new (...args: never[]) => Error) {
	return (error: unknown): void => {
		if (!(error instanceof type)) {
			throw error;
		}
	};
}

async function fails(): Promise<never> {
	throw new Error("upstream is down");
}

function hangs(signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason as Error), {
			once: true,
		});
	});
}
