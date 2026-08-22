// What importing this package costs before it has done any work: the module
// graph it pulls in, the milliseconds a cold process spends on it, and what
// else it drags along.
//
// Every sample is a process of its own. A module graph loads once and then
// answers from a cache, so an in-process measurement of import cost is a
// measurement of the cache.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { budgets } from "../lib/budgets.ts";
import { graph } from "../lib/graph.ts";
import { host, runtime, subject } from "../lib/host.ts";
import { installed, manifest } from "../lib/installed.ts";
import { Report } from "../lib/report.ts";
import { type Summary, bytes, count, milliseconds, summarise } from "../lib/stats.ts";

/** What one run of lib/startup-probe.ts reports about itself. */
interface Probe {
	readonly mode: string;
	readonly entered: number;
	readonly imported: number;
	readonly called: number;
	readonly heapUsed: number;
	readonly timers: number;
}

const samples = Number(process.env.STARTUP_SAMPLES ?? 10);
const budget = budgets("startup");
const probe = fileURLToPath(new URL("../lib/startup-probe.ts", import.meta.url));

const report = new Report(
	"Startup",
	"What does a process pay to import this package, before it has called anything?"
);

report.fact("Host", host());
report.fact("Runtime", runtime());
report.fact("Subject", subject());
report.fact(
	"Method",
	`${samples} processes per mode, one discarded for warmup, timed with performance.now() from inside the child`
);

const boot = run("boot");
const core = run("import");
const http = run("http");
const first = run("call");

const cold = report.section("Cold start", [
	"Mode",
	"What the process did",
	"Min",
	"Median",
	"Max",
]);

cold.row([
	"boot",
	"Node started, nothing imported",
	...times(boot, (sample) => sample.entered),
]);

cold.row([
	"import",
	"import firefly-limiter",
	...times(core, (sample) => sample.imported - sample.entered),
]);

cold.row([
	"http",
	"both entry points",
	...times(http, (sample) => sample.imported - sample.entered),
]);

cold.row([
	"call",
	"import, build a Dependency, run one call",
	...times(first, (sample) => sample.called - sample.entered),
]);

cold.note(
	"The boot row is Node itself and is what the other rows are measured on top of: they start from the same `performance.now()` origin and subtract the moment the child entered."
);

const heap = median(core, (sample) => sample.heapUsed) - median(boot, (sample) => sample.heapUsed);
const timers = Math.max(...first.map((sample) => sample.timers));

const graphs = report.section("What the import pulls in", [
	"Entry point",
	"Modules",
	"Source bytes",
]);

const coreGraph = graph("firefly-limiter");
const httpGraph = graph("firefly-limiter/http");
const both = graph("firefly-limiter", "firefly-limiter/http");

graphs.row(["`firefly-limiter`", count(coreGraph.modules), bytes(coreGraph.bytes)]);
graphs.row(["`firefly-limiter/http`", count(httpGraph.modules), bytes(httpGraph.bytes)]);
graphs.row(["both, counting shared modules once", count(both.modules), bytes(both.bytes)]);

graphs.note(
	"Walked from the entry points rather than counted from the file listing: what ships and what loads are different numbers, and only one of them is on the critical path."
);

const dependencies = Object.keys(manifest().dependencies ?? {});
const disk = await installed();

const shipped = report.section("What npm installed", ["Measure", "Value"]);

shipped.row(["Files", count(disk.files.length)]);
shipped.row(["On disk", bytes(disk.bytes)]);
shipped.row([
	"Dependencies",
	dependencies.length === 0 ? "none" : dependencies.join(", "),
]);
shipped.row(["Heap after the import, over an empty process", bytes(heap)]);
shipped.row(["Timers held after the first call", count(timers)]);

report.gate(
	"Import cost",
	median(core, (sample) => sample.imported - sample.entered),
	budget.import,
	milliseconds
);

report.gate(
	"Time to the first call",
	median(first, (sample) => sample.called - sample.entered),
	budget["first-call"],
	milliseconds
);

report.gate("Modules loaded, both entry points", both.modules, budget.modules, count);
report.gate("Source bytes loaded, both entry points", both.bytes, budget.graph, bytes);
report.gate("Runtime dependencies", dependencies.length, budget.dependencies, count);

process.exitCode = report.finish();

/** `samples` cold processes in `mode`, with the first one thrown away. */
function run(mode: string): Probe[] {
	const results: Probe[] = [];

	for (let sample = 0; sample <= samples; sample++) {
		const child = spawnSync(process.execPath, [probe, mode], { encoding: "utf8" });

		if (child.status !== 0) {
			process.stderr.write(child.stderr ?? "");
			throw new Error(`the ${mode} probe did not finish`);
		}

		if (sample > 0) {
			results.push(JSON.parse(child.stdout) as Probe);
		}
	}

	return results;
}

function measure(probes: readonly Probe[], of: (probe: Probe) => number): Summary {
	return summarise(probes.map(of));
}

function median(probes: readonly Probe[], of: (probe: Probe) => number): number {
	return measure(probes, of).median;
}

function times(probes: readonly Probe[], of: (probe: Probe) => number): string[] {
	const summary = measure(probes, of);

	return [
		milliseconds(summary.min),
		milliseconds(summary.median),
		milliseconds(summary.max),
	];
}
