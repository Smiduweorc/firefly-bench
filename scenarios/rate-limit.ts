// A bucket that has been full since the process started lets the first burst
// through. After that the rate is the rate.

import { Dependency, constant, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import { type Measured, type Scenario, histogram } from "./scenario.ts";

const calls = 1_000;
const capacity = 100;
const perSecond = 50;
const seconds = 10;

export const rateLimit: Scenario = {
	name: "Rate limit",
	claim: `${count(calls)} calls at once against a bucket of ${capacity} refilling at ${perSecond}/s. The first second may burst; every second after it should be the configured rate.`,

	async run(): Promise<Measured> {
		const clock = new VirtualClock();
		const random = seeded(0x7a7e);
		const upstream = new Upstream({ clock, random, latency: 5 });

		const dependency = new Dependency({
			name: "metered",
			attempts: 1,
			backoff: constant(100, { jitter: "none" }),
			shouldRetry: retryAnything,
			deadline: 60_000,
			breaker: false,
			rateLimit: { capacity, perSecond },
			clock,
		});

		const pending = Array.from({ length: calls }, () =>
			dependency.run(upstream.handle).catch(() => undefined)
		);

		await clock.settle();
		await Promise.all(pending);

		const perWindow = histogram(upstream.arrivals, 1_000);
		const rows: (string | number)[][] = [];

		for (let second = 0; second < seconds; second++) {
			rows.push([
				`${second} - ${second + 1} s`,
				count(perWindow.get(second) ?? 0),
				second === 0 ? `${capacity} banked + ${perSecond} refilled` : `${perSecond} refilled`,
			]);
		}

		return {
			columns: ["Window", "Requests sent", "Tokens available"],
			rows,
			note: "The bucket is the burst you have agreed to allow, not an accident: it is what lets a client that has been quiet spend what it did not use, and it is why capacity and rate are configured separately.",
			metrics: [
				{
					key: "rate-limit-burst",
					label: "Requests in the first second",
					value: perWindow.get(0) ?? 0,
					format: count,
				},
			],
		};
	},
};
