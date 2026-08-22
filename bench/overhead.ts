// What wrapping a call costs when nothing goes wrong, which is the case every
// call is in almost all of the time.

import { budgets } from "../lib/budgets.ts";
import { host, runtime, subject } from "../lib/host.ts";
import { consumed, perCall, throughput } from "../lib/measure.ts";
import { Report } from "../lib/report.ts";
import { type Summary, nanoseconds } from "../lib/stats.ts";
import { type Subject, subjects } from "../lib/subjects.ts";

interface Measured extends Subject {
	readonly result: Summary;
}

const iterations = Number(process.env.ITERATIONS ?? 20_000);
const samples = Number(process.env.SAMPLES ?? 7);
const budget = budgets("overhead");

const report = new Report(
	"Overhead",
	"What does a call cost with a policy around it, against the same call with nothing around it?"
);

report.fact("Host", host());
report.fact("Runtime", runtime());
report.fact("Subject", subject());
report.fact(
	"Method",
	`${iterations.toLocaleString("en-US")} sequential calls per sample, median of ${samples} samples, 2 discarded for warmup`
);

const measured = new Map<string, Measured>();

for (const item of subjects()) {
	measured.set(item.name, {
		...item,
		result: await perCall(item.run, { iterations, samples }),
	});
}

const baselines = new Map(
	[...measured.values()]
		.filter((item) => item.baseline)
		.map((item) => [item.group, item.result.median])
);

const table = report.section("Cost of one call", [
	"Subject",
	"Min",
	"Median",
	"Max",
	"Over the bare call",
]);

for (const item of measured.values()) {
	table.row([
		item.name,
		nanoseconds(item.result.min),
		nanoseconds(item.result.median),
		nanoseconds(item.result.max),
		item.baseline ? "baseline" : nanoseconds(over(item)),
	]);
}

table.note(
	"The action is an already resolved promise, so every figure above the baseline is the policy itself: no I/O is being averaged into it."
);

// A deadline costs about forty times what any other policy does, and the table
// above does not explain why, so this one prices the pieces. None of them are
// Firefly's: they are what Node charges for the parts a cancellable deadline is
// made of, and two of them are most of what the measured build pays.
const parts = report.section("What a deadline is made of", [
	"Primitive",
	"Min",
	"Median",
	"Max",
]);

const cancelled = Symbol("cancelled");

for (const [name, primitive] of [
	["new AbortController()", async () => new AbortController().signal.aborted],
	[
		"AbortSignal.any([caller, deadline])",
		async () =>
			AbortSignal.any([
				new AbortController().signal,
				new AbortController().signal,
			]).aborted,
	],
	[
		"the same link, forwarded by hand",
		async () => {
			const caller = new AbortController();
			const attempt = new AbortController();
			const forward = (): void => attempt.abort(caller.signal.reason);

			caller.signal.addEventListener("abort", forward, { once: true });
			caller.signal.removeEventListener("abort", forward);

			return attempt.signal.aborted;
		},
	],
	[
		"controller.abort(), with no reason",
		async () => {
			const controller = new AbortController();
			controller.abort();
			return controller.signal.aborted;
		},
	],
	[
		"controller.abort(reason)",
		async () => {
			const controller = new AbortController();
			controller.abort(cancelled);
			return controller.signal.aborted;
		},
	],
	[
		"setTimeout(1s), then clearTimeout",
		async () => clearTimeout(setTimeout(() => undefined, 1_000)),
	],
] as const) {
	const result = await perCall(primitive, { iterations, samples });

	parts.row([
		name,
		nanoseconds(result.min),
		nanoseconds(result.median),
		nanoseconds(result.max),
	]);
}

parts.note(
	"`AbortSignal.any` registers the composite with a FinalizationRegistry, so what it holds comes back on a turn of the event loop rather than from the collector: that is the cost, and it is why these batches yield between samples. `abort()` with no reason builds a `DOMException`, and building one captures a stack trace. Between them they are about 6 µs of what a deadline costs here, and the cheap equivalents in the rows above buy the same guarantees without it."
);

const concurrent = report.section("Calls per second, 64 in flight", [
	"Subject",
	"Min",
	"Median",
	"Max",
]);

const inFlight = [
	"bare action",
	"Dependency.run",
	"Dependency.run, every policy at once",
];

for (const item of subjects().filter((candidate) => inFlight.includes(candidate.name))) {
	const result = await throughput(item.run, {
		total: Number(process.env.THROUGHPUT_CALLS ?? 100_000),
		concurrency: 64,
	});

	concurrent.row([item.name, rate(result.min), rate(result.median), rate(result.max)]);
}

for (const [name, key] of [
	["stack(retry, breaker, timeout)", "stack"],
	["Dependency.run", "dependency"],
	["Dependency.run, every policy at once", "dependency-full"],
	["transport(fetch, policy)", "transport"],
] as const) {
	report.gate(`${name} over the bare call`, over(find(name)), budget[key], nanoseconds);
}

report.fact("Checksum", consumed().toLocaleString("en-US"));

process.exitCode = report.finish();

/** How much of a subject's cost is the policy rather than the call itself. */
function over(item: Measured): number {
	return item.result.median - (baselines.get(item.group) ?? Number.NaN);
}

function find(name: string): Measured {
	const item = measured.get(name);

	if (item === undefined) {
		throw new Error(`no subject called ${name}`);
	}

	return item;
}

function rate(value: number): string {
	return `${Math.round(value).toLocaleString("en-US")}/s`;
}
