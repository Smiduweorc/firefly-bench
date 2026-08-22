// Every configuration the cost benchmarks measure, built fresh so a run
// cannot inherit another run's breaker window or bucket.
//
// The action is `async () => 1`: a promise that is already resolved, so what
// is left in the number is the policy and nothing else.

import {
	Bulkhead,
	CircuitBreaker,
	Dependency,
	type DependencyOptions,
	type Policy,
	RateLimiter,
	SingleFlight,
	exponential,
	retry,
	retryAnything,
	stack,
	timeout,
} from "firefly-limiter";
import { type Transport, transport } from "firefly-limiter/http";

import type { Run } from "./measure.ts";

/** One thing the cost benchmarks put a number against. */
export interface Subject {
	/** Subjects are compared against the baseline of their own group. */
	readonly group: "policy" | "http";
	/** The call everything in the group is measured against. */
	readonly baseline?: boolean;
	readonly name: string;
	readonly run: Run;
}

const work = async (): Promise<number> => 1;

const schedule = exponential({ base: 100, max: 5_000 });

function dependency(extra: Partial<DependencyOptions> = {}): Dependency {
	return new Dependency({
		name: "bench",
		attempts: 3,
		backoff: schedule,
		shouldRetry: retryAnything,
		deadline: 1_000,
		breaker: { threshold: 5, resetAfter: 30_000 },
		...extra,
	});
}

export function subjects(): Subject[] {
	const plain = dependency();
	const reused = plain.wrap(work);

	const everything = dependency({
		bulkhead: { concurrency: 64, queue: 128 },
		rateLimit: { capacity: 1_000_000, perSecond: 1_000_000 },
		budget: { ratio: 0.2, capacity: 100 },
		hedge: { attempts: 2, delay: 200 },
	});

	const send: Transport = async () => new Response(null, { status: 200 });
	const wrapped = transport(send, plain.policy);
	const url = "https://bench.invalid/resource";

	return [
		{ group: "policy", baseline: true, name: "bare action", run: () => work() },
		{ group: "policy", name: "timeout(1s)", run: wrap(timeout(1_000)) },
		{
			group: "policy",
			name: "retry(3 attempts, first one succeeds)",
			run: wrap(
				retry({ attempts: 3, backoff: schedule, shouldRetry: retryAnything })
			),
		},
		{
			group: "policy",
			name: "circuit breaker (5 consecutive)",
			run: wrap(new CircuitBreaker({ threshold: 5, resetAfter: 30_000 }).policy),
		},
		{
			group: "policy",
			name: "circuit breaker (window of 100)",
			run: wrap(
				new CircuitBreaker({
					window: { size: 100, minimumCalls: 20, failureRate: 0.5 },
					resetAfter: 30_000,
				}).policy
			),
		},
		{
			group: "policy",
			name: "rate limiter (token available)",
			run: wrap(
				new RateLimiter({ capacity: 1_000_000, perSecond: 1_000_000 }).policy
			),
		},
		{
			group: "policy",
			name: "bulkhead (slot free)",
			run: wrap(new Bulkhead({ concurrency: 64 }).policy),
		},
		{
			group: "policy",
			name: "single flight (nothing to join)",
			run: wrap(new SingleFlight().policy("bench")),
		},
		{
			group: "policy",
			name: "stack(retry, breaker, timeout)",
			run: wrap(
				stack(
					retry({ attempts: 3, backoff: schedule, shouldRetry: retryAnything }),
					new CircuitBreaker({ threshold: 5, resetAfter: 30_000 }).policy,
					timeout(1_000)
				)
			),
		},
		{
			group: "policy",
			name: "Dependency.run",
			run: () => plain.run(work),
		},
		{
			group: "policy",
			name: "Dependency.wrap, called again",
			run: () => reused(),
		},
		{
			group: "policy",
			name: "Dependency.run + share",
			run: () => plain.run(work, { share: "one" }),
		},
		{
			group: "policy",
			name: "Dependency.run + fallback",
			run: () => plain.run(work, { fallback: () => 0 }),
		},
		{
			group: "policy",
			name: "Dependency.run, every policy at once",
			run: () => everything.run(work),
		},
		{
			group: "http",
			baseline: true,
			name: "transport: the fetch stub alone",
			run: () => send(new Request(url)),
		},
		{
			group: "http",
			name: "transport(fetch, policy)",
			run: () => wrapped(new Request(url)),
		},
	];
}

function wrap(policy: Policy): Run {
	const wrapped = policy(work);
	return () => wrapped();
}
