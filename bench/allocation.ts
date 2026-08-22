// What a wrapped call allocates, and what it keeps.
//
// The claim being checked is that a policy costs the collector one call's
// worth of short-lived objects and nothing else: no per-attempt cost for
// attempts that were never made, and nothing left behind afterwards.
//
// Every figure comes from a process of its own (see lib/alloc-probe.ts for
// why), so this file starts children and arranges what they answer.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { budgets } from "../lib/budgets.ts";
import { host, runtime, subject } from "../lib/host.ts";
import { flags } from "../lib/measure.ts";
import { Report } from "../lib/report.ts";
import { type Summary, bytes } from "../lib/stats.ts";
import { subjects } from "../lib/subjects.ts";

const iterations = Number(process.env.ALLOC_ITERATIONS ?? 20_000);
const samples = Number(process.env.SAMPLES ?? 5);
const budget = budgets("allocation");

const probe = fileURLToPath(new URL("../lib/alloc-probe.ts", import.meta.url));
const heap = fileURLToPath(new URL("../lib/heap-probe.ts", import.meta.url));

const report = new Report(
	"Allocation",
	"What does one call through a policy leave for the garbage collector, and what does it leave behind for good?"
);

report.fact("Host", host());
report.fact("Runtime", runtime());
report.fact("Subject", subject());
report.fact(
	"Method",
	`heapUsed across ${iterations.toLocaleString("en-US")} calls under ${flags.join(" ")}, median of ${samples} batches, one process per measurement; the semi-space is large enough that a batch is never collected part-way through`
);

const measured = subjects().map((item) => ({
	...item,
	result: measure(`subject:${item.name}`),
}));

const baselines = new Map(
	measured
		.filter((item) => item.baseline)
		.map((item) => [item.group, item.result.median])
);

const table = report.section("Bytes per call", [
	"Subject",
	"Min",
	"Median",
	"Max",
	"Over the bare call",
]);

for (const item of measured) {
	table.row([
		item.name,
		bytes(item.result.min),
		bytes(item.result.median),
		bytes(item.result.max),
		item.baseline
			? "baseline"
			: bytes(item.result.median - (baselines.get(item.group) ?? Number.NaN)),
	]);
}

table.note(
	"All of it is short-lived: a call's controllers, its listeners and the promises between the policies. None of it survives the call."
);

// A policy configured for a bad day should cost nothing on a good one.
const unused = report.section("Room that was never used", [
	"Configuration",
	"Bytes per call",
	"Against the smallest",
]);

const attemptRows = [1, 3, 10, 50];
const attemptCosts = attemptRows.map((attempts) => measure(`attempts:${attempts}`).median);
const smallestAttempt = attemptCosts[0] ?? Number.NaN;

for (const [index, attempts] of attemptRows.entries()) {
	const cost = attemptCosts[index] ?? Number.NaN;
	unused.row([`attempts: ${attempts}, first one succeeds`, bytes(cost), bytes(cost - smallestAttempt)]);
}

const windowRows = [10, 100, 1_000];
const windowCosts = windowRows.map((size) => measure(`window:${size}`).median);
const smallestWindow = windowCosts[0] ?? Number.NaN;

for (const [index, size] of windowRows.entries()) {
	const cost = windowCosts[index] ?? Number.NaN;
	unused.row([`breaker window of ${size} calls`, bytes(cost), bytes(cost - smallestWindow)]);
}

const withBudget = measure("max-elapsed").median;

unused.row([
	"retry with a 30s maxElapsed budget",
	bytes(withBudget),
	bytes(withBudget - smallestAttempt),
]);

unused.note(
	"An attempt that is never made costs nothing: the schedule is a closure and the attempt loop allocates when it goes round, not when it is configured."
);

const held = report.section("What repeating the calls does to the heap", [
	"Round",
	"Calls so far",
	"Heap after the round",
]);

const rounds = Number(process.env.RETAINED_ROUNDS ?? 4);
const perRound = Number(process.env.RETAINED_CALLS ?? 200_000);

// With an ordinary heap rather than the one the figures above need.
const growth = spawnSync(process.execPath, ["--expose-gc", heap], {
	encoding: "utf8",
	env: { ...process.env, ROUNDS: String(rounds), CALLS: String(perRound) },
});

if (growth.status !== 0) {
	process.stderr.write(growth.stderr ?? "");
	throw new Error("the heap probe did not finish");
}

const kept = JSON.parse(growth.stdout) as { heap: number[]; growth: number };

for (const [index, size] of kept.heap.entries()) {
	held.row([
		index === 0 ? "0 (working set, discarded)" : String(index),
		((index + 1) * perRound).toLocaleString("en-US"),
		bytes(size),
	]);
}

held.note(
	"The first round is the heap finding its working set; what matters is every round after it. A dependency with a breaker window, a queue and a bucket holds those and nothing per call."
);

const perAttempt =
	((attemptCosts[3] ?? 0) - smallestAttempt) / ((attemptRows[3] ?? 1) - (attemptRows[0] ?? 0));

report.gate(
	"Dependency.run over the bare call",
	(measured.find((item) => item.name === "Dependency.run")?.result.median ?? Number.NaN) -
		(baselines.get("policy") ?? Number.NaN),
	budget.dependency,
	bytes
);

report.gate("Per attempt never made", perAttempt, budget["unused-attempt"], bytes);

report.gate(
	`Heap growth over ${(rounds * perRound).toLocaleString("en-US")} calls, after the first round`,
	kept.growth,
	budget.retained,
	bytes
);

process.exitCode = report.finish();

/** One measurement, in a child that does nothing else. */
function measure(spec: string): Summary {
	const child = spawnSync(process.execPath, [...flags, probe, spec], {
		encoding: "utf8",
		env: { ...process.env, ALLOC_ITERATIONS: String(iterations), SAMPLES: String(samples) },
	});

	if (child.status !== 0) {
		process.stderr.write(child.stderr ?? "");
		throw new Error(`the allocation probe did not finish: ${spec}`);
	}

	return JSON.parse(child.stdout) as Summary;
}
