// A thousand callers want the same thing at the same time.

import { Dependency, exponential, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import type { Measured, Scenario } from "./scenario.ts";

const callers = 1_000;
const latency = 50;

async function requests(share: string | undefined): Promise<number> {
	const clock = new VirtualClock();
	const random = seeded(0xc0a1);
	const upstream = new Upstream({ clock, random, latency });

	const dependency = new Dependency({
		name: "shared",
		attempts: 3,
		backoff: exponential({ base: 100, max: 1_000, random }),
		shouldRetry: retryAnything,
		deadline: 1_000,
		breaker: false,
		clock,
	});

	const answers = Array.from({ length: callers }, () =>
		dependency.run(upstream.handle, share === undefined ? {} : { share })
	);

	await clock.settle();
	const settled = await Promise.all(answers);

	if (settled.length !== callers) {
		throw new Error("a caller went unanswered");
	}

	return upstream.requests;
}

export const coalesce: Scenario = {
	name: "Coalescing",
	claim: `${count(callers)} callers ask for the same key while one request is in flight. All of them should be answered, by one request.`,

	async run(): Promise<Measured> {
		const separate = await requests(undefined);
		const shared = await requests("the-same-thing");

		return {
			columns: ["Calls", "Requests the dependency saw", "Callers answered"],
			rows: [
				[`${count(callers)}, no share key`, count(separate), count(callers)],
				[`${count(callers)}, share: "the-same-thing"`, count(shared), count(callers)],
			],
			note: "Nothing is kept once the call settles: the next caller starts a new request. That is the whole difference between coalescing and a cache, and it is why there is no expiry to configure.",
			metrics: [
				{
					key: "coalesced-requests",
					label: "Requests behind the shared key",
					value: shared,
					format: count,
				},
			],
		};
	},
};
