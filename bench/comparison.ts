// The same job, done by other libraries.
//
// Every other benchmark here measures Firefly against Firefly, which can only
// tell you it has not got worse. This one puts the same work through cockatiel,
// opossum, p-retry, p-timeout and p-limit on the same host in the same process,
// because "900 nanoseconds" means nothing without something to hold it against.
//
// Nothing here is gated. Another library getting faster is not a regression in
// this one, and a benchmark that fails the job when somebody else improves
// would be an argument rather than a measurement.

import {
	ConsecutiveBreaker,
	ExponentialBackoff,
	TimeoutStrategy,
	bulkhead as cockatielBulkhead,
	circuitBreaker as cockatielBreaker,
	retry as cockatielRetry,
	timeout as cockatielTimeout,
	handleAll,
	wrap,
} from "cockatiel";
import {
	Bulkhead,
	CircuitBreaker,
	Dependency,
	exponential,
	retry,
	retryAnything,
	timeout,
} from "firefly-limiter";
import CircuitBreaker4 from "opossum";
import pLimit from "p-limit";
import pRetry from "p-retry";
import pTimeout from "p-timeout";

import { host, runtime } from "../lib/host.ts";
import { type Run, consumed, perCall } from "../lib/measure.ts";
import { installed, manifest } from "../lib/installed.ts";
import { Report } from "../lib/report.ts";
import { type Summary, bytes, count, multiple, nanoseconds } from "../lib/stats.ts";

/** One library's answer to whatever the group is about. */
interface Contender {
	readonly library: string;
	readonly configuration: string;
	readonly run: Run;
}

interface Group {
	readonly name: string;
	/** What every contender in it is being asked to do. */
	readonly job: string;
	/** Where they are not doing the same thing, which is most of the interest. */
	readonly caveat: string;
	readonly contenders: readonly Contender[];
}

const iterations = Number(process.env.ITERATIONS ?? 20_000);
const samples = Number(process.env.SAMPLES ?? 7);

const work = async (): Promise<number> => 1;
const schedule = exponential({ base: 100, max: 5_000 });

const firefly = {
	retry: retry({ attempts: 3, backoff: schedule, shouldRetry: retryAnything })(work),
	timeout: timeout(1_000)(work),
	breaker: new CircuitBreaker({ threshold: 5, resetAfter: 30_000 }).policy(work),
	bulkhead: new Bulkhead({ concurrency: 64, queue: 128 }).policy(work),
	everything: new Dependency({
		name: "comparison",
		attempts: 3,
		backoff: schedule,
		shouldRetry: retryAnything,
		deadline: 1_000,
		breaker: { threshold: 5, resetAfter: 30_000 },
		bulkhead: { concurrency: 64, queue: 128 },
	}),
};

const cockatiel = {
	retry: cockatielRetry(handleAll, { maxAttempts: 3, backoff: new ExponentialBackoff() }),
	timeout: cockatielTimeout(1_000, TimeoutStrategy.Aggressive),
	breaker: cockatielBreaker(handleAll, {
		halfOpenAfter: 30_000,
		breaker: new ConsecutiveBreaker(5),
	}),
	bulkhead: cockatielBulkhead(64, 128),
};

const opossum = new CircuitBreaker4(work, {
	timeout: false,
	errorThresholdPercentage: 50,
	resetTimeout: 30_000,
});

const limit = pLimit(64);

const groups: readonly Group[] = [
	{
		name: "Retry, when the first attempt succeeds",
		job: "wrap an action in three attempts and an exponential schedule, then call it once successfully",
		caveat: "cockatiel counts retries where Firefly counts attempts, and p-retry takes retries as `retries`. On the path measured here all three run the action exactly once.",
		contenders: [
			{
				library: "firefly-limiter",
				configuration: "retry({ attempts: 3, backoff: exponential })",
				run: () => firefly.retry(),
			},
			{
				library: "cockatiel",
				configuration: "retry(handleAll, { maxAttempts: 3, backoff: ExponentialBackoff })",
				run: () => cockatiel.retry.execute(work),
			},
			{
				library: "p-retry",
				configuration: "pRetry(work, { retries: 2 })",
				run: () => pRetry(work, { retries: 2 }),
			},
		],
	},
	{
		name: "A deadline of one second",
		job: "give the action a second to finish, and abandon it if it does not",
		caveat: "Firefly and cockatiel's aggressive strategy both abort the attempt's signal, so the work stops. p-timeout races a promise that has already been started and cannot cancel it, which is a smaller job and a smaller number.",
		contenders: [
			{
				library: "firefly-limiter",
				configuration: "timeout(1_000)",
				run: () => firefly.timeout(),
			},
			{
				library: "cockatiel",
				configuration: "timeout(1_000, TimeoutStrategy.Aggressive)",
				run: () => cockatiel.timeout.execute(work),
			},
			{
				library: "p-timeout",
				configuration: "pTimeout(work(), { milliseconds: 1_000 })",
				run: () => pTimeout(work(), { milliseconds: 1_000 }),
			},
		],
	},
	{
		name: "A closed circuit breaker",
		job: "record one successful call against a breaker that trips after five consecutive failures",
		caveat: "opossum keeps a rolling window of latency statistics and emits an event per call, and its breaker trips on an error rate rather than on a run of failures; it is doing more per call than the other two by design.",
		contenders: [
			{
				library: "firefly-limiter",
				configuration: "new CircuitBreaker({ threshold: 5, resetAfter: 30_000 })",
				run: () => firefly.breaker(),
			},
			{
				library: "cockatiel",
				configuration: "circuitBreaker(handleAll, { breaker: ConsecutiveBreaker(5) })",
				run: () => cockatiel.breaker.execute(work),
			},
			{
				library: "opossum",
				configuration: "new CircuitBreaker(work, { timeout: false, errorThresholdPercentage: 50 })",
				run: () => opossum.fire(),
			},
		],
	},
	{
		name: "A bulkhead with a free slot",
		job: "take one of sixty-four concurrency slots, run, and give it back",
		caveat: "p-limit is a concurrency limiter rather than a bulkhead: it queues without a bound and has nothing to refuse with. Firefly and cockatiel both refuse once the queue is full as well.",
		contenders: [
			{
				library: "firefly-limiter",
				configuration: "new Bulkhead({ concurrency: 64, queue: 128 })",
				run: () => firefly.bulkhead(),
			},
			{
				library: "cockatiel",
				configuration: "bulkhead(64, 128)",
				run: () => cockatiel.bulkhead.execute(work),
			},
			{
				library: "p-limit",
				configuration: "pLimit(64)",
				run: () => limit(work),
			},
		],
	},
	{
		name: "Retry, breaker, bulkhead and a deadline at once",
		job: "one call through the whole arrangement, with nothing going wrong",
		caveat: "Firefly assembles the order itself and cockatiel takes it as the argument order; this is the same four policies either way. Neither p-retry nor opossum composes, which is the reason the first two exist.",
		contenders: [
			{
				library: "firefly-limiter",
				configuration: "Dependency.run (retry, breaker, bulkhead, deadline)",
				run: () => firefly.everything.run(work),
			},
			{
				library: "cockatiel",
				configuration: "wrap(retry, circuitBreaker, bulkhead, timeout).execute",
				run: () =>
					wrap(
						cockatiel.retry,
						cockatiel.breaker,
						cockatiel.bulkhead,
						cockatiel.timeout
					).execute(work),
			},
		],
	},
];

const report = new Report(
	"Comparison",
	"The same work through other libraries, on this host, in this process."
);

report.fact("Host", host());
report.fact("Runtime", runtime());
report.fact(
	"Method",
	`${iterations.toLocaleString("en-US")} sequential calls per sample, median of ${samples} samples, against an action that is an already resolved promise`
);

for (const group of groups) {
	const measured: { contender: Contender; result: Summary }[] = [];

	for (const contender of group.contenders) {
		measured.push({ contender, result: await perCall(contender.run, { iterations, samples }) });
	}

	const baseline = measured[0]?.result.median ?? Number.NaN;

	const section = report.section(group.name, [
		"Library",
		"Configuration",
		"Min",
		"Median",
		"Max",
		"Against Firefly",
	]);

	for (const { contender, result } of measured) {
		section.row([
			contender.library,
			contender.configuration,
			nanoseconds(result.min),
			nanoseconds(result.median),
			nanoseconds(result.max),
			contender.library === "firefly-limiter"
				? "-"
				: multiple(result.median / baseline),
		]);
	}

	section.note(`**The job:** ${group.job}`);
	section.note(`**Where they differ:** ${group.caveat}`);
}

const footprint = report.section("What each one costs to install", [
	"Library",
	"Version",
	"Runtime dependencies",
	"Files",
	"On disk",
]);

for (const name of ["firefly-limiter", "cockatiel", "opossum", "p-retry", "p-timeout", "p-limit"]) {
	const installation = await installed(name);
	const dependencies = Object.keys(manifest(name).dependencies ?? {});

	footprint.row([
		name,
		manifest(name).version,
		dependencies.length === 0 ? "none" : dependencies.join(", "),
		count(installation.files.length),
		bytes(installation.bytes),
	]);
}

footprint.note(
	"What npm put on disk, transitive dependencies not included: a package with one dependency brings that package's dependencies too."
);

report.fact("Checksum", consumed().toLocaleString("en-US"));

process.exitCode = report.finish();

// opossum keeps a rolling window on a timer, which would hold the process open.
opossum.shutdown();
