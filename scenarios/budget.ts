// Everyone is on their third attempt at once. A retry budget is the part that
// can see the total.

import { Dependency, exponential, retryAnything } from "firefly-limiter";

import { VirtualClock } from "../lib/clock.ts";
import { seeded } from "../lib/random.ts";
import { count, multiple } from "../lib/stats.ts";
import { Upstream } from "../lib/upstream.ts";
import type { Measured, Scenario } from "./scenario.ts";

const calls = 10_000;
const wave = 100;
const between = 50;
const ratio = 0.2;
const capacity = 100;

async function amplification(budget: boolean): Promise<number> {
	const clock = new VirtualClock();
	const random = seeded(0xb0b0);
	const upstream = new Upstream({ clock, random, latency: 20, fails: true });

	const dependency = new Dependency({
		name: "amplified",
		attempts: 3,
		backoff: exponential({ base: 200, max: 2_000, random }),
		shouldRetry: retryAnything,
		deadline: 1_000,
		breaker: false,
		budget: budget ? { ratio, capacity } : undefined,
		clock,
	});

	const pending: Promise<unknown>[] = [];

	// Sent at a steady rate rather than all at once: a budget earns as calls
	// arrive, so a single burst would flatter it.
	for (let sent = 0; sent < calls; sent += wave) {
		for (let i = 0; i < wave; i++) {
			pending.push(dependency.run(upstream.handle).catch(() => undefined));
		}

		await clock.advance(between);
	}

	await clock.settle();
	await Promise.all(pending);

	return upstream.requests / calls;
}

export const budget: Scenario = {
	name: "Retry budget",
	claim: `${count(calls)} calls to a dependency that fails every one of them, with three attempts each. A budget of ${ratio} caps the extra traffic those retries can add.`,

	async run(): Promise<Measured> {
		const unbudgeted = await amplification(false);
		const budgeted = await amplification(true);

		return {
			columns: ["Configuration", "Requests per call", "Extra load"],
			rows: [
				[
					"attempts: 3, no budget",
					multiple(unbudgeted),
					multiple(unbudgeted - 1),
				],
				[
					`attempts: 3, budget ratio ${ratio}, capacity ${capacity}`,
					multiple(budgeted),
					multiple(budgeted - 1),
				],
			],
			note: `\`attempts: 3\` bounds one call and cannot see the other ${count(calls - 1)}. The budget is a ceiling on the extra traffic in total, which is the number the dependency feels: ${multiple(unbudgeted)} of its usual load at the moment it is least able to take it, against ${multiple(budgeted)}.`,
			metrics: [
				{
					key: "budget-amplification",
					label: "Load on a failing dependency, with a budget",
					value: budgeted,
					format: multiple,
				},
			],
		};
	},
};
