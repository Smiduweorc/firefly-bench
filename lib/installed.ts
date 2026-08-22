// Where the published package actually landed, and what it brought with it.

import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The package under test, and the default for everything in this module. */
const subject = "firefly-limiter";

/** The parts of a manifest a benchmark has an opinion about. */
export interface Manifest {
	readonly name: string;
	readonly version: string;
	readonly dependencies?: Readonly<Record<string, string>>;
}

/** Every file in the installed package, and what it weighs on disk. */
export interface Installed {
	readonly root: string;
	readonly files: readonly string[];
	readonly bytes: number;
}

/** The directory a package was installed into. */
export function packageRoot(name = subject): string {
	let directory = dirname(fileURLToPath(import.meta.resolve(name)));

	while (!existsSync(join(directory, "package.json"))) {
		const parent = dirname(directory);

		if (parent === directory) {
			throw new Error(`${name} is installed without a package.json`);
		}

		directory = parent;
	}

	return directory;
}

/**
 * The manifest, read from disk rather than imported: the package does not
 * export `./package.json`, and a benchmark should read what npm installed
 * anyway.
 */
export function manifest(name = subject): Manifest {
	return JSON.parse(
		readFileSync(join(packageRoot(name), "package.json"), "utf8")
	) as Manifest;
}

export async function installed(name = subject): Promise<Installed> {
	const root = packageRoot(name);
	const files: string[] = [];
	let bytes = 0;

	const walk = async (directory: string): Promise<void> => {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);

			if (entry.isDirectory()) {
				await walk(path);
				continue;
			}

			files.push(path);
			bytes += statSync(path).size;
		}
	};

	await walk(root);
	return { root, files, bytes };
}
