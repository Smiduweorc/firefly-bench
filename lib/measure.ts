// Timing a call that costs less than a microsecond, without measuring the
// timer instead: each sample runs a batch of calls and divides.

import { type Summary, summarise } from "./stats.ts";

/** A call under measurement. The index is there for a subject that needs one. */
export type Run = (index: number) => Promise<unknown>;

export interface PerCallOptions {
	readonly iterations?: number;
	readonly samples?: number;
	readonly warmup?: number;
}

export interface ThroughputOptions {
	readonly total?: number;
	readonly concurrency?: number;
	readonly samples?: number;
}

let sink = 0;

/**
 * Consumes a result so the engine cannot decide the call was pointless and
 * remove it. Reading {@link consumed} once at the end keeps it observable.
 */
export function consume(value: unknown): number {
	sink += typeof value === "number" ? value : 1;
	return sink;
}

export function consumed(): number {
	return sink;
}

/**
 * Nanoseconds per call, as the median over `samples` batches of `iterations`
 * sequential calls, after `warmup` batches thrown away for the JIT.
 */
export async function perCall(
	run: Run,
	options: PerCallOptions = {}
): Promise<Summary> {
	const iterations = options.iterations ?? 20_000;
	const samples = options.samples ?? 7;
	const warmup = options.warmup ?? 2;
	const results: number[] = [];

	for (let batch = 0; batch < warmup + samples; batch++) {
		await breathe();

		const started = process.hrtime.bigint();

		for (let i = 0; i < iterations; i++) {
			consume(await run(i));
		}

		const elapsed = Number(process.hrtime.bigint() - started);

		if (batch >= warmup) {
			results.push(elapsed / iterations);
		}
	}

	return summarise(results);
}

/**
 * Calls per second with `concurrency` calls in flight, which is the number a
 * bulkhead or a limiter actually shapes.
 */
export async function throughput(
	run: Run,
	options: ThroughputOptions = {}
): Promise<Summary> {
	const total = options.total ?? 50_000;
	const concurrency = options.concurrency ?? 64;
	const samples = options.samples ?? 3;
	const results: number[] = [];

	for (let batch = 0; batch < samples + 1; batch++) {
		await breathe();

		const started = process.hrtime.bigint();
		let issued = 0;

		const worker = async (): Promise<void> => {
			while (issued < total) {
				issued++;
				consume(await run(issued));
			}
		};

		await Promise.all(Array.from({ length: concurrency }, () => worker()));

		const elapsed = Number(process.hrtime.bigint() - started) / 1e9;

		if (batch > 0) {
			results.push(total / elapsed);
		}
	}

	return summarise(results);
}

/**
 * Bytes allocated per call, as the median over `samples` batches.
 *
 * V8 is asked for a semi-space big enough that a batch never triggers a
 * collection (see `flags`), so the growth in `heapUsed` across a batch is what
 * the batch allocated rather than what survived it. A garbage collection
 * before each batch puts every sample on the same footing.
 */
export async function perCallBytes(
	run: Run,
	options: PerCallOptions = {}
): Promise<Summary> {
	const collect = collector();
	const iterations = options.iterations ?? 20_000;
	const samples = options.samples ?? 5;
	const warmup = options.warmup ?? 5_000;
	const results: number[] = [];

	for (let batch = 0; batch < samples; batch++) {
		await breathe();

		for (let i = 0; i < warmup; i++) {
			consume(await run(i));
		}

		collect();
		const before = process.memoryUsage().heapUsed;

		for (let i = 0; i < iterations; i++) {
			consume(await run(i));
		}

		results.push((process.memoryUsage().heapUsed - before) / iterations);
	}

	return summarise(results);
}

/**
 * A turn of the event loop between batches.
 *
 * Every call through a policy builds an `AbortSignal.any` composite, and what
 * one holds is reclaimed through a FinalizationRegistry rather than by the
 * collector alone: the callbacks run on a turn of the loop, and a batch of
 * calls is nothing but microtasks. Without this the heap keeps every signal a
 * batch created, the next batch is measuring collection rather than the
 * policy, and a long run exhausts the heap.
 */
async function breathe(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 1));
}

/**
 * Three turns of the event loop, each followed by a full collection: what it
 * takes for the last calls' controllers, listeners and weakly held records to
 * go. One collection is not enough, and the heap reads high if you ask too
 * soon.
 */
export async function quiesce(collect: () => void): Promise<void> {
	for (let i = 0; i < 3; i++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		collect();
	}
}

/**
 * A full collection, or an explanation of what the process is missing. V8 only
 * exposes this under `--expose-gc`, and every allocation figure here is
 * meaningless without it.
 */
export function collector(): () => void {
	const gc = globalThis.gc;

	if (typeof gc !== "function") {
		throw new Error("heap measurement needs --expose-gc");
	}

	return () => {
		gc({ type: "major", execution: "sync" });
	};
}

/** The flags allocation measurement has to run under. */
export const flags = ["--expose-gc", "--max-semi-space-size=256"];
