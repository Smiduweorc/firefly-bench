// Four hundred callers, twenty slots. What the dependency sees is twenty.

import { Dependency, exponential, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count, median, milliseconds } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import { type Measured, type Scenario, largest } from "./scenario.ts";

const callers = 400;
const concurrency = 20;
const latency = 25;
const queueTimeout = 1_000;

export const bulkhead: Scenario = {
	name: "Bulkhead",
	claim: `${count(callers)} callers arrive at once against a limit of ${concurrency}. The dependency should never see more than ${concurrency} at a time, and nobody should wait longer than the queue timeout.`,

	async run(): Promise<Measured> {
		const clock = new VirtualClock();
		const random = seeded(0xb0d1);
		const upstream = new Upstream({ clock, random, latency });

		const dependency = new Dependency({
			name: "limited",
			attempts: 1,
			backoff: exponential({ base: 100, max: 1_000, random }),
			shouldRetry: retryAnything,
			deadline: 5_000,
			breaker: false,
			bulkhead: { concurrency, queue: callers, queueTimeout },
			clock,
		});

		let refused = 0;

		const pending = Array.from({ length: callers }, () =>
			dependency.run(upstream.handle).catch(() => {
				refused++;
			})
		);

		await clock.settle();
		await Promise.all(pending);

		// Every caller arrived at zero, so when a request reached the
		// dependency is how long it waited for a slot.
		const waits = upstream.arrivals;

		return {
			columns: ["Measure", "Value"],
			rows: [
				["Callers", count(callers)],
				["Concurrency limit", count(concurrency)],
				["Most the dependency saw at once", count(upstream.maxInFlight)],
				["Median wait for a slot", milliseconds(median(waits))],
				["Longest wait for a slot", milliseconds(largest(waits))],
				["Refused rather than queued", count(refused)],
			],
			note: `The queue is what turns a refusal into a wait: with ${count(callers)} callers and ${count(concurrency)} slots, everyone is served in the time it takes to run ${count(callers / concurrency)} rounds, and the dependency never sees the burst at all.`,
			metrics: [
				{
					key: "bulkhead-in-flight",
					label: "Most the dependency saw at once",
					value: upstream.maxInFlight,
					format: count,
				},
				{
					key: "queue-wait",
					label: "Longest wait for a slot",
					value: largest(waits),
					format: milliseconds,
				},
			],
		};
	},
};
