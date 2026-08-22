// Summaries of a set of samples, and the units they are reported in.

/** What every table here reports about a set of samples. */
export interface Summary {
	readonly min: number;
	readonly median: number;
	readonly max: number;
	readonly samples: number;
}

/** How a number is written out once it reaches a table. */
export type Format = (value: number) => string;

/** Ascending copy, so a caller's array is never reordered under it. */
export function ordered(values: readonly number[]): number[] {
	return [...values].sort((a, b) => a - b);
}

/** The value at `q` of the way through the sorted samples, interpolated. */
export function quantile(values: readonly number[], q: number): number {
	const sorted = ordered(values);

	if (sorted.length === 0) {
		return Number.NaN;
	}

	const position = (sorted.length - 1) * q;
	const lower = sorted[Math.floor(position)] ?? Number.NaN;
	const upper = sorted[Math.ceil(position)] ?? Number.NaN;

	return lower + (upper - lower) * (position - Math.floor(position));
}

export function median(values: readonly number[]): number {
	return quantile(values, 0.5);
}

export function summarise(values: readonly number[]): Summary {
	const sorted = ordered(values);

	return {
		min: sorted[0] ?? Number.NaN,
		median: median(sorted),
		max: sorted[sorted.length - 1] ?? Number.NaN,
		samples: sorted.length,
	};
}

export function nanoseconds(value: number): string {
	if (value < 1_000) {
		return `${value.toFixed(0)} ns`;
	}

	if (value < 1_000_000) {
		return `${(value / 1_000).toFixed(2)} µs`;
	}

	return `${(value / 1_000_000).toFixed(2)} ms`;
}

export function bytes(value: number): string {
	if (Math.abs(value) < 1024) {
		return `${value.toFixed(0)} B`;
	}

	if (Math.abs(value) < 1024 * 1024) {
		return `${(value / 1024).toFixed(1)} KiB`;
	}

	return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
}

export function milliseconds(value: number): string {
	return `${value.toFixed(2)} ms`;
}

export function percent(value: number): string {
	return `${(value * 100).toFixed(2)}%`;
}

export function multiple(value: number): string {
	return `${value.toFixed(2)}x`;
}

export function count(value: number): string {
	return value.toLocaleString("en-US");
}
