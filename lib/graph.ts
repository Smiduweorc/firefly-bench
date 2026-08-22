// The module graph an import actually pulls in, walked from the entry points
// rather than counted from the file listing: what ships and what loads are
// different numbers, and only one of them is on the critical path.

import { readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** What an entry point costs to load. */
export interface Graph {
	readonly modules: number;
	readonly bytes: number;
	readonly files: readonly string[];
}

const specifiers = /(?:from|import)\s*\(?\s*"(\.[^"]+)"/g;

/**
 * Every file reachable from `entries` by a static or dynamic import, counting
 * a module two entry points share only once.
 */
export function graph(...entries: readonly string[]): Graph {
	const seen = new Map<string, number>();
	const queue = entries.map((entry) => fileURLToPath(import.meta.resolve(entry)));

	for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
		if (seen.has(path)) {
			continue;
		}

		const source = readFileSync(path, "utf8");
		seen.set(path, source.length);

		for (const [, specifier] of source.matchAll(specifiers)) {
			if (specifier !== undefined) {
				queue.push(withExtension(resolve(dirname(path), specifier)));
			}
		}
	}

	return {
		modules: seen.size,
		bytes: [...seen.values()].reduce((total, size) => total + size, 0),
		files: [...seen.keys()],
	};
}

function withExtension(path: string): string {
	return extname(path) === "" ? join(`${path}.js`) : path;
}
