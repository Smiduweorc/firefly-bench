// Every client failed at the same moment. Do they all come back at the same
// moment too?
//
// This is the thing the package is named after: Photinus carolinus flashes in
// unison, and a retry schedule without jitter does the same to a dependency
// that has just come back up.

import { type Jitter, Dependency, exponential, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count, milliseconds, percent } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import { type Measured, type Scenario, histogram, largest } from "./scenario.ts";

const clients = 5_000;
const attempts = 5;
const bucket = 100;

interface Stampede {
	readonly retries: number;
	readonly peak: number;
	readonly share: number;
	readonly last: number;
}

async function stampede(jitter: Jitter): Promise<Stampede> {
	const clock = new VirtualClock();
	const random = seeded(0x5eed);
	const upstream = new Upstream({ clock, random, latency: 5, fails: true });

	const dependency = new Dependency({
		name: "herd",
		attempts,
		backoff: exponential({ base: 1_000, max: 30_000, jitter, random }),
		shouldRetry: retryAnything,
		deadline: 5_000,
		breaker: false,
		clock,
	});

	const calls = Array.from({ length: clients }, () =>
		dependency.run(upstream.handle).catch(() => undefined)
	);

	await clock.settle();
	await Promise.all(calls);

	// Everything after the opening burst, which is the callers' own traffic
	// rather than anything the schedule decided.
	const retries = upstream.arrivals.filter((at) => at > 0);
	const peak = largest(histogram(retries, bucket).values());

	return {
		retries: retries.length,
		peak,
		share: peak / retries.length,
		last: largest(retries),
	};
}

export const herd: Scenario = {
	name: "Thundering herd",
	claim: `${count(clients)} clients fail at once and retry ${attempts - 1} times each. Full jitter should spread the retries out; without it they arrive together.`,

	async run(): Promise<Measured> {
		const jittered = await stampede("full");
		const synchronised = await stampede("none");

		return {
			columns: [
				"Schedule",
				"Retries sent",
				`Busiest ${bucket} ms`,
				"Share of retries",
				"Last retry at",
			],
			rows: [
				[
					"exponential, full jitter",
					count(jittered.retries),
					count(jittered.peak),
					percent(jittered.share),
					milliseconds(jittered.last),
				],
				[
					"exponential, no jitter",
					count(synchronised.retries),
					count(synchronised.peak),
					percent(synchronised.share),
					milliseconds(synchronised.last),
				],
			],
			note: `Without jitter every client waits the same ${count(1_000)} ms and the whole wave lands in one bucket. Full jitter spreads each wave over the interval it was going to wait anyway, which costs nothing and is why it is the default.`,
			metrics: [
				{
					key: "herd-peak-share",
					label: `Retries in the busiest ${bucket} ms, jittered`,
					value: jittered.share,
					format: percent,
				},
			],
		};
	},
};
