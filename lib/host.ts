// What the numbers were measured on, which is the difference between a
// benchmark and a boast.

import { cpus, totalmem } from "node:os";

import { manifest } from "./installed.ts";

export function host(): string {
	const model = cpus()[0]?.model ?? "unknown CPU";

	return `${cpus().length} vCPU, ${model.trim()}, ${(totalmem() / 1024 ** 3).toFixed(1)} GB RAM`;
}

export function runtime(): string {
	return `Node ${process.versions.node}, V8 ${process.versions.v8}`;
}

/** The version of the package under test, read from what npm installed. */
export function subject(): string {
	const installed = manifest();
	return `${installed.name}@${installed.version}`;
}
