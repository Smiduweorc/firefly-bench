// Not what a call costs, but what the policies actually do: whether the herd
// is spread out, whether an open circuit really stops the traffic, whether a
// hedge cuts the tail without doubling the load.
//
// Every scenario runs on a virtual clock. Firefly reads time through one
// interface and never calls setTimeout itself, so a 30 second reset window and
// a five minute backoff cost this benchmark nothing but promise scheduling,
// and the numbers are exact rather than timing-dependent.

import { budgets } from "../lib/budgets.ts";
import { host, runtime, subject } from "../lib/host.ts";
import { Report } from "../lib/report.ts";
import { scenarios } from "../scenarios/index.ts";

const budget = budgets("behaviour");
const only = process.env.SCENARIO;

const report = new Report(
	"Behaviour",
	"Under load and under failure, do the policies do what they say?"
);

report.fact("Host", host());
report.fact("Runtime", runtime());
report.fact("Subject", subject());
report.fact(
	"Method",
	"a simulated upstream and a virtual clock, with every random draw seeded, so a scenario answers the same here as it does on the runner"
);

const chosen = scenarios.filter(
	(scenario) => only === undefined || scenario.name.toLowerCase().includes(only.toLowerCase())
);

if (chosen.length === 0) {
	throw new Error(`no scenario matches ${only}`);
}

for (const scenario of chosen) {
	const measured = await scenario.run();
	const section = report.section(scenario.name, measured.columns);

	for (const row of measured.rows) {
		section.row(row);
	}

	section.note(scenario.claim);

	if (measured.note !== undefined) {
		section.note(measured.note);
	}

	for (const metric of measured.metrics) {
		report.gate(
			`${scenario.name}: ${metric.label}`,
			metric.value,
			budget[metric.key],
			metric.format
		);
	}
}

process.exitCode = report.finish();
