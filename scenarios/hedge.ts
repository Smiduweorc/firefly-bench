// A slow call is not a failure, and waiting for one to become a failure is how
// a p99 turns into a timeout.

import { Dependency, exponential, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count, milliseconds, multiple, percent, quantile } from "../lib/stats.ts";
import { Upstream, bimodal } from "../lib/upstream.ts";
import type { Measured, Scenario } from "./scenario.ts";

const calls = 2_000;
const body = 20;
const tail = 800;
const share = 0.02;
const delay = 100;

interface Latencies {
	readonly p50: number;
	readonly p99: number;
	readonly worst: number;
	readonly requests: number;
}

async function measure(hedged: boolean): Promise<Latencies> {
	const clock = new VirtualClock();
	const random = seeded(0x8ed6);
	const upstream = new Upstream({
		clock,
		random,
		latency: bimodal({ body, tail, share }),
	});

	const dependency = new Dependency({
		name: "slow",
		attempts: 1,
		backoff: exponential({ base: 100, max: 1_000, random }),
		shouldRetry: retryAnything,
		deadline: 5_000,
		breaker: false,
		hedge: hedged ? { attempts: 2, delay } : undefined,
		clock,
	});

	const latencies: number[] = [];

	const pending = Array.from({ length: calls }, () =>
		dependency.run(upstream.handle).then(() => {
			latencies.push(clock.now());
		})
	);

	await clock.settle();
	await Promise.all(pending);

	return {
		p50: quantile(latencies, 0.5),
		p99: quantile(latencies, 0.99),
		worst: quantile(latencies, 1),
		requests: upstream.requests,
	};
}

export const hedge: Scenario = {
	name: "Hedging",
	claim: `A dependency that answers in ${body} ms ${percent(1 - share)} of the time and ${tail} ms otherwise. A second attempt after ${delay} ms should cut the tail without doubling the traffic.`,

	async run(): Promise<Measured> {
		const plain = await measure(false);
		const hedged = await measure(true);

		return {
			columns: ["Configuration", "p50", "p99", "Worst", "Requests sent"],
			rows: [
				[
					"one attempt",
					milliseconds(plain.p50),
					milliseconds(plain.p99),
					milliseconds(plain.worst),
					count(plain.requests),
				],
				[
					`hedge: 2 attempts, ${delay} ms apart`,
					milliseconds(hedged.p50),
					milliseconds(hedged.p99),
					milliseconds(hedged.worst),
					count(hedged.requests),
				],
			],
			note: "The extra traffic is the share of calls that were slow enough to be hedged, which is why the delay belongs near the p95 rather than the p50: set it at the median and every call is sent twice.",
			metrics: [
				{
					key: "hedge-p99-share",
					label: "p99 with a hedge, against p99 without",
					value: hedged.p99 / plain.p99,
					format: multiple,
				},
				{
					key: "hedge-extra-load",
					label: "Extra requests the hedge cost",
					value: hedged.requests / plain.requests - 1,
					format: percent,
				},
			],
		};
	},
};
