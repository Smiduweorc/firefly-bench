// The dependency is down and stays down. How much of the traffic still
// reaches it?

import {
	CircuitOpenError,
	Dependency,
	constant,
	retryAnything,
} from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count, milliseconds, percent } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import type { Measured, Scenario } from "./scenario.ts";

const calls = 5_000;
const every = 12;
const resetAfter = 30_000;

export const breaker: Scenario = {
	name: "Circuit breaker",
	claim: `${count(calls)} calls over ${(calls * every) / 1_000} s to a dependency that is refusing everything. Once the breaker is open, calls should fail without leaving the process.`,

	async run(): Promise<Measured> {
		const clock = new VirtualClock();
		const random = seeded(0xb12e);
		const upstream = new Upstream({ clock, random, latency: 20, fails: true });

		let openedAt = Number.NaN;
		let probes = 0;
		let shed = 0;

		const dependency = new Dependency({
			name: "down",
			attempts: 3,
			backoff: constant(100, { jitter: "none" }),
			shouldRetry: retryAnything,
			deadline: 1_000,
			breaker: { threshold: 5, resetAfter },
			clock,
			onEvent: (event) => {
				if (event.type === "circuit-open" && Number.isNaN(openedAt)) {
					openedAt = clock.now();
				}

				if (event.type === "circuit-half-open") {
					probes++;
				}
			},
		});

		const pending: Promise<void>[] = [];

		for (let call = 0; call < calls; call++) {
			pending.push(
				dependency.run(upstream.handle).then(
					() => undefined,
					(error: unknown) => {
						if (error instanceof CircuitOpenError) {
							shed++;
						}
					}
				)
			);

			await clock.advance(every);
		}

		await clock.settle();
		await Promise.all(pending);

		return {
			columns: ["Measure", "Value"],
			rows: [
				["Calls made", count(calls)],
				["Calls that reached the dependency", count(upstream.requests)],
				["Calls refused by the open circuit", count(shed)],
				["Breaker opened at", milliseconds(openedAt)],
				["Trial calls allowed through afterwards", count(probes)],
			],
			note: `One trial call every ${resetAfter / 1_000} s is the whole of the traffic an open circuit lets through, and a failed trial closes it again. The load on something that is down is a property of the reset window, not of how many callers there are.`,
			metrics: [
				{
					key: "breaker-shed",
					label: "Calls that never left the process",
					value: shed / calls,
					format: percent,
				},
			],
		};
	},
};
