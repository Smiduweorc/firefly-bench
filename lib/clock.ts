// The clock every scenario runs on. Firefly reads time through one interface
// and never calls setTimeout itself, so a five minute outage is a few hundred
// milliseconds of promise scheduling here.
//
// This is the virtual clock from the package's testing guide with its timer
// set replaced by a heap: a scenario holds tens of thousands of pending
// deadlines at once, and scanning them all to find the next one is what would
// make these runs slow.

import type { Clock } from "firefly-limiter";

interface Timer {
	readonly at: number;
	readonly sequence: number;
	cancelled: boolean;
	fire(): void;
}

const flush = (): Promise<void> =>
	new Promise((resolve) => setImmediate(resolve));

class Timers {
	#heap: Timer[] = [];

	push(timer: Timer): void {
		this.#heap.push(timer);

		let index = this.#heap.length - 1;

		while (index > 0) {
			const parent = (index - 1) >> 1;

			if (!before(this.#at(index), this.#at(parent))) {
				break;
			}

			this.#swap(index, parent);
			index = parent;
		}
	}

	peek(): Timer | undefined {
		return this.#heap[0];
	}

	pop(): Timer | undefined {
		const top = this.#heap[0];
		const last = this.#heap.pop();

		if (last !== undefined && this.#heap.length > 0 && last !== top) {
			this.#heap[0] = last;
			this.#sink(0);
		}

		return top;
	}

	#sink(start: number): void {
		let index = start;

		for (;;) {
			const left = index * 2 + 1;
			const right = left + 1;
			let smallest = index;

			if (left < this.#heap.length && before(this.#at(left), this.#at(smallest))) {
				smallest = left;
			}

			if (right < this.#heap.length && before(this.#at(right), this.#at(smallest))) {
				smallest = right;
			}

			if (smallest === index) {
				return;
			}

			this.#swap(index, smallest);
			index = smallest;
		}
	}

	#at(index: number): Timer {
		const timer = this.#heap[index];

		if (timer === undefined) {
			throw new RangeError(`no timer at ${index}`);
		}

		return timer;
	}

	#swap(a: number, b: number): void {
		[this.#heap[a], this.#heap[b]] = [this.#at(b), this.#at(a)];
	}
}

// Ties go to whoever slept first, so a queue served in order stays in order.
function before(a: Timer, b: Timer): boolean {
	return a.at === b.at ? a.sequence < b.sequence : a.at < b.at;
}

export class VirtualClock implements Clock {
	#now = 0;
	#timers = new Timers();
	#sequence = 0;

	now(): number {
		return this.#now;
	}

	sleep(ms: number, signal?: AbortSignal): Promise<void> {
		if (signal?.aborted) {
			return Promise.reject(signal.reason as Error);
		}

		return new Promise((resolve, reject) => {
			const abort = (): void => {
				timer.cancelled = true;
				reject(signal?.reason as Error);
			};

			const timer: Timer = {
				at: this.#now + ms,
				sequence: this.#sequence++,
				cancelled: false,
				fire: () => {
					signal?.removeEventListener("abort", abort);
					resolve();
				},
			};

			this.#timers.push(timer);
			signal?.addEventListener("abort", abort, { once: true });
		});
	}

	/** Moves time forward by `ms`, firing whatever falls due on the way. */
	async advance(ms: number): Promise<void> {
		const target = this.#now + ms;

		for (;;) {
			await flush();

			const next = this.#next();

			if (next === undefined || next.at > target) {
				break;
			}

			this.#now = Math.max(this.#now, next.at);

			for (;;) {
				const due = this.#next();

				if (due === undefined || due.at > this.#now) {
					break;
				}

				this.#timers.pop()?.fire();
			}
		}

		this.#now = target;
		await flush();
	}

	/**
	 * Moves forward to whatever is due next, until nothing is, so a scenario
	 * can say "let it all finish" without knowing how long that takes.
	 */
	async settle(limit = Number.POSITIVE_INFINITY): Promise<void> {
		for (;;) {
			await flush();

			const next = this.#next();

			if (next === undefined || next.at > limit) {
				return;
			}

			await this.advance(Math.max(next.at - this.#now, 0));
		}
	}

	#next(): Timer | undefined {
		for (;;) {
			const top = this.#timers.peek();

			if (top === undefined) {
				return undefined;
			}

			if (!top.cancelled) {
				return top;
			}

			this.#timers.pop();
		}
	}
}
