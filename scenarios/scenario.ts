// What a behaviour scenario is: a claim, a run that measures it, and the
// numbers the job is allowed to fail on.

import type { Format } from "../lib/stats.ts";

/** One number gated against `budgets.json`. */
export interface Metric {
	/** The key under `behaviour` in budgets.json. A metric with no budget there is reported and not gated. */
	readonly key: string;
	readonly label: string;
	readonly value: number;
	readonly format: Format;
}

/** What a scenario answers with: a table, and the numbers worth gating. */
export interface Measured {
	readonly columns: readonly string[];
	readonly rows: readonly (readonly (string | number)[])[];
	readonly note?: string;
	readonly metrics: readonly Metric[];
}

export interface Scenario {
	/** Titles the section in the report. */
	readonly name: string;
	readonly claim: string;
	run(): Promise<Measured>;
}

/** The largest of a set of samples, without spreading it across a call. */
export function largest(values: Iterable<number>): number {
	let max = Number.NEGATIVE_INFINITY;

	for (const value of values) {
		max = Math.max(max, value);
	}

	return max;
}

/** How many of `values` fall in each `size` wide bucket, by bucket index. */
export function histogram(values: Iterable<number>, size: number): Map<number, number> {
	const buckets = new Map<number, number>();

	for (const value of values) {
		const slot = Math.floor(value / size);
		buckets.set(slot, (buckets.get(slot) ?? 0) + 1);
	}

	return buckets;
}
