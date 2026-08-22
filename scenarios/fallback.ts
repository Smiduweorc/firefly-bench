// Everything failed. The caller still gets an answer.

import { Dependency, exponential, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import type { Measured, Scenario } from "./scenario.ts";

const calls = 1_000;
const stale = -1;

export const fallbacks: Scenario = {
	name: "Fallback",
	claim: `${count(calls)} calls to a dependency that is refusing everything, each with something to answer with instead. No caller should see an error.`,

	async run(): Promise<Measured> {
		const clock = new VirtualClock();
		const random = seeded(0xfa11);
		const upstream = new Upstream({ clock, random, latency: 20, fails: true });

		const dependency = new Dependency({
			name: "degraded",
			attempts: 3,
			backoff: exponential({ base: 200, max: 2_000, random }),
			shouldRetry: retryAnything,
			deadline: 1_000,
			breaker: { threshold: 5, resetAfter: 30_000 },
			clock,
		});

		let substituted = 0;
		let errors = 0;

		const pending = Array.from({ length: calls }, () =>
			dependency
				.run(upstream.handle, {
					fallback: () => {
						substituted++;
						return stale;
					},
				})
				.then(
					(answer) => {
						if (answer !== stale) {
							throw new Error("the call was expected to fail");
						}
					},
					() => {
						errors++;
					}
				)
		);

		await clock.settle();
		await Promise.all(pending);

		return {
			columns: ["Measure", "Value"],
			rows: [
				["Calls", count(calls)],
				["Answered from the substitute", count(substituted)],
				["Errors that reached a caller", count(errors)],
				["Attempts the dependency saw", count(upstream.requests)],
			],
			note: "The handler is given the failure, so the decision to answer with something stale is made with the error in hand. Declining is throwing from it, which puts the caller back where they would have been.",
			metrics: [
				{
					key: "fallback-errors",
					label: "Errors that reached a caller",
					value: errors,
					format: count,
				},
			],
		};
	},
};
