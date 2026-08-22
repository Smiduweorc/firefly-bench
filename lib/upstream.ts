// The thing being called: a service with a latency distribution, a failure
// mode and a capacity, driven by the same virtual clock as the policies. It
// counts what actually reached it, which is the number most of these
// scenarios are about.

import type { Clock } from "firefly-limiter";

/** One request, as the latency and failure functions see it. */
export interface Arrival {
	/** When it arrived, on the scenario's clock. */
	readonly at: number;
	/** Its number, counting from one. */
	readonly request: number;
	/** How many were already running when it arrived, including itself. */
	readonly inFlight: number;
	/** The scenario's seeded generator. */
	readonly random: () => number;
}

export interface UpstreamOptions {
	readonly clock: Clock;
	/** Defaults to `Math.random`, which no scenario here should be using. */
	readonly random?: () => number;
	readonly latency?: number | ((arrival: Arrival) => number);
	readonly fails?: boolean | ((arrival: Arrival) => boolean);
	/** Requests past this many in flight are served slower, not refused. */
	readonly capacity?: number;
}

/** What a simulated service answers with when it is unhappy. */
export class UpstreamError extends Error {
	override readonly name = "UpstreamError";

	constructor(message = "upstream refused the request") {
		super(message);
	}
}

export class Upstream {
	readonly #clock: Clock;
	readonly #random: () => number;
	readonly #latency: (arrival: Arrival) => number;
	readonly #fails: (arrival: Arrival) => boolean;
	readonly #capacity: number | undefined;

	/** Arrival time of every request that reached it. */
	readonly arrivals: number[] = [];

	requests = 0;
	inFlight = 0;
	maxInFlight = 0;
	served = 0;
	refused = 0;
	cancelled = 0;

	constructor(options: UpstreamOptions) {
		this.#clock = options.clock;
		this.#random = options.random ?? Math.random;
		this.#latency = asFunction(options.latency ?? 0);
		this.#fails = asFunction(options.fails ?? false);
		this.#capacity = options.capacity;

		this.handle = this.handle.bind(this);
	}

	/**
	 * An action: hand it straight to `run`, or to a policy.
	 *
	 * A request past `capacity` is served slower rather than refused, because
	 * that is what an overloaded service does and what a bulkhead or an
	 * adaptive limit has to notice on its own.
	 */
	async handle(signal?: AbortSignal): Promise<number> {
		const at = this.#clock.now();
		const arrival: Arrival = {
			at,
			request: ++this.requests,
			inFlight: ++this.inFlight,
			random: this.#random,
		};

		this.arrivals.push(at);
		this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);

		try {
			const ms = this.#latency(arrival) * this.#congestion(arrival.inFlight);

			if (ms > 0) {
				await this.#clock.sleep(ms, signal);
			}

			if (this.#fails(arrival)) {
				this.refused++;
				throw new UpstreamError();
			}

			this.served++;
			return arrival.request;
		} catch (error) {
			if (signal?.aborted) {
				this.cancelled++;
			}

			throw error;
		} finally {
			this.inFlight--;
		}
	}

	#congestion(inFlight: number): number {
		if (this.#capacity === undefined || inFlight <= this.#capacity) {
			return 1;
		}

		return (inFlight / this.#capacity) ** 2;
	}
}

/**
 * A latency drawn from a body and a tail, which is the shape that makes a
 * hedge worth anything: most calls are quick, a few are not, and being slow
 * is not correlated with being slow again.
 */
export function bimodal({
	body,
	tail,
	share,
}: {
	body: number;
	tail: number;
	share: number;
}): (arrival: Arrival) => number {
	return ({ random }) => (random() < share ? tail : body);
}

function asFunction<T>(
	value: T | ((arrival: Arrival) => T)
): (arrival: Arrival) => T {
	return typeof value === "function"
		? (value as (arrival: Arrival) => T)
		: () => value;
}
