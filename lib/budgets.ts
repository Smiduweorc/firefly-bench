// The ceilings the job fails on, kept in one file so a regression gate can be
// argued with in a pull request rather than in a script.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** A ceiling, a floor, or both. */
export interface Budget {
	readonly max?: number;
	readonly min?: number;
}

/** The budgets for one benchmark, by metric. */
export type Budgets = Readonly<Record<string, Budget | undefined>>;

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const path = process.env.BUDGETS ?? join(root, "budgets.json");
const all = JSON.parse(readFileSync(path, "utf8")) as Readonly<
	Record<string, Budgets | undefined>
>;

/** The budgets for one benchmark, or an empty set when it has none. */
export function budgets(name: string): Budgets {
	return all[name] ?? {};
}
