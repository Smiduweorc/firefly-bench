// One allocation measurement, in a process of its own.
//
// Measuring several subjects in one process does not work: the same object
// reads 115 B when it is measured first and 788 B when it is measured last.
// What grows is the harness, not the policy (a call site that has seen
// sixteen different subjects allocates on every call by itself), and a number
// that depends on its position in a list is not a measurement. So each subject
// gets a process, and every one of them is measured under the same conditions.

import {
	CircuitBreaker,
	Dependency,
	exponential,
	retry,
	retryAnything,
} from "firefly-limiter";

import { type Run, perCallBytes } from "./measure.ts";
import { subjects } from "./subjects.ts";

const spec = process.argv[2] ?? "";
const iterations = Number(process.env.ALLOC_ITERATIONS ?? 20_000);
const samples = Number(process.env.SAMPLES ?? 5);

const schedule = exponential({ base: 100, max: 5_000 });
const work = async (): Promise<number> => 1;

const result = await perCallBytes(choose(spec), { iterations, samples });

process.stdout.write(`${JSON.stringify({ spec, ...result })}\n`);

/** The one thing this process was started to measure. */
function choose(request: string): Run {
	const separator = request.indexOf(":");
	const kind = separator === -1 ? request : request.slice(0, separator);
	const argument = separator === -1 ? "" : request.slice(separator + 1);

	if (kind === "subject") {
		const subject = subjects().find((candidate) => candidate.name === argument);

		if (subject === undefined) {
			throw new Error(`no subject called ${argument}`);
		}

		return subject.run;
	}

	if (kind === "attempts") {
		const dependency = new Dependency({
			name: "attempts",
			attempts: Number(argument),
			backoff: schedule,
			shouldRetry: retryAnything,
			deadline: 1_000,
			breaker: { threshold: 5, resetAfter: 30_000 },
		});

		return () => dependency.run(work);
	}

	if (kind === "window") {
		const breaker = new CircuitBreaker({
			window: { size: Number(argument), minimumCalls: 20, failureRate: 0.5 },
			resetAfter: 30_000,
		});

		const wrapped = breaker.policy(work);
		return () => wrapped();
	}

	if (kind === "max-elapsed") {
		const wrapped = retry({
			attempts: 5,
			backoff: schedule,
			shouldRetry: retryAnything,
			maxElapsed: 30_000,
		})(work);

		return () => wrapped();
	}

	throw new Error(`unknown measurement: ${request}`);
}
