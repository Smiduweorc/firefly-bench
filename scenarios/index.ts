// Every behaviour scenario, in the order the report reads them.

import { breaker } from "./breaker.ts";
import { budget } from "./budget.ts";
import { bulkhead } from "./bulkhead.ts";
import { coalesce } from "./coalesce.ts";
import { deadlines } from "./deadline.ts";
import { fallbacks } from "./fallback.ts";
import { hedge } from "./hedge.ts";
import { herd } from "./herd.ts";
import { rateLimit } from "./rate-limit.ts";
import type { Scenario } from "./scenario.ts";

export const scenarios: readonly Scenario[] = [
	herd,
	breaker,
	budget,
	coalesce,
	bulkhead,
	hedge,
	deadlines,
	rateLimit,
	fallbacks,
];
