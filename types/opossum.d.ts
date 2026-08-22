// opossum ships no type declarations of its own, and the last published
// @types/opossum is for an older major. This is the part bench/comparison.ts
// calls, and is not an attempt at the rest of the surface.

declare module "opossum" {
	interface Options {
		/** Milliseconds, or `false` for a breaker that does not also time calls out. */
		readonly timeout?: number | false;
		readonly errorThresholdPercentage?: number;
		readonly resetTimeout?: number;
		readonly rollingCountTimeout?: number;
		readonly rollingCountBuckets?: number;
	}

	export default class CircuitBreaker<A extends unknown[] = unknown[], R = unknown> {
		constructor(action: (...args: A) => Promise<R>, options?: Options);
		fire(...args: A): Promise<R>;
		/** Stops the rolling-window timer, so the process can exit. */
		shutdown(): void;
	}
}
