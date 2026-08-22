// A deadline that only abandons the waiting is not a deadline. This one
// abandons the work.

import { Dependency, TimeoutError, constant, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count, median, milliseconds } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import { type Measured, type Scenario, largest } from "./scenario.ts";

const calls = 1_000;
const deadline = 100;
const hangsFor = 10_000;

export const deadlines: Scenario = {
	name: "Deadlines",
	claim: `${count(calls)} calls to something that will not answer for ${hangsFor / 1_000} s, under a ${deadline} ms deadline. Every one should be abandoned at the deadline, and the work with it.`,

	async run(): Promise<Measured> {
		const clock = new VirtualClock();
		const random = seeded(0xdead);
		const upstream = new Upstream({ clock, random, latency: hangsFor });

		const dependency = new Dependency({
			name: "hangs",
			attempts: 1,
			backoff: constant(100, { jitter: "none" }),
			shouldRetry: retryAnything,
			deadline,
			breaker: false,
			clock,
		});

		const overshoot: number[] = [];
		let timedOut = 0;

		const pending = Array.from({ length: calls }, () =>
			dependency.run(upstream.handle).then(
				() => {
					throw new Error("the call was expected to time out");
				},
				(error: unknown) => {
					if (error instanceof TimeoutError) {
						timedOut++;
					}

					overshoot.push(clock.now() - deadline);
				}
			)
		);

		await clock.settle();
		await Promise.all(pending);

		return {
			columns: ["Measure", "Value"],
			rows: [
				["Calls", count(calls)],
				["Abandoned at the deadline", count(timedOut)],
				["Requests the dependency was still holding", count(upstream.cancelled)],
				["Median overshoot", milliseconds(median(overshoot))],
				["Worst overshoot", milliseconds(largest(overshoot))],
			],
			note: "The caller is answered and the request is cancelled at the same moment: the action is given the signal, so a deadline reaching a `fetch` closes the socket rather than leaving it to finish into nothing.",
			metrics: [
				{
					key: "deadline-overshoot",
					label: "Worst overshoot past the deadline",
					value: largest(overshoot),
					format: milliseconds,
				},
			],
		};
	},
};
