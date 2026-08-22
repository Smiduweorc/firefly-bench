// One report per benchmark: an aligned table on stdout, the same thing as
// markdown in the job summary, and the numbers as JSON for anything else.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Budget } from "./budgets.ts";
import type { Format } from "./stats.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

interface Gate {
	readonly label: string;
	readonly value: number;
	readonly budget: Budget | undefined;
	readonly format: Format;
	readonly passed: boolean;
}

export class Section {
	readonly title: string;
	readonly columns: readonly string[];
	readonly rows: string[][] = [];
	readonly notes: string[] = [];

	constructor(title: string, columns: readonly string[]) {
		this.title = title;
		this.columns = columns;
	}

	row(cells: readonly (string | number)[]): this {
		this.rows.push(cells.map((cell) => String(cell)));
		return this;
	}

	note(text: string): this {
		this.notes.push(text);
		return this;
	}
}

export class Report {
	readonly name: string;
	readonly question: string;

	readonly #gates: Gate[] = [];
	readonly #sections: Section[] = [];
	readonly #facts: [string, string][] = [];

	constructor(name: string, question: string) {
		this.name = name;
		this.question = question;
	}

	/** A line of context above the tables: what was measured, on what. */
	fact(label: string, value: string | number): this {
		this.#facts.push([label, String(value)]);
		return this;
	}

	section(title: string, columns: readonly string[]): Section {
		const section = new Section(title, columns);
		this.#sections.push(section);
		return section;
	}

	/**
	 * A number the job fails on. `budget` is `{ max }` or `{ min }`; a metric
	 * with no budget configured is reported and not gated, so adding a
	 * measurement never fails a run on its own.
	 */
	gate(
		label: string,
		value: number,
		budget: Budget | undefined,
		format: Format = String
	): boolean {
		const passed =
			budget === undefined ||
			((budget.max === undefined || value <= budget.max) &&
				(budget.min === undefined || value >= budget.min));

		this.#gates.push({ label, value, budget, format, passed });
		return passed;
	}

	/** Prints everything, records it, and answers with the process exit code. */
	finish(): number {
		const failed = this.#gates.filter((gate) => !gate.passed);

		process.stdout.write(`\n${this.name}\n${"=".repeat(this.name.length)}\n`);
		process.stdout.write(`${this.question}\n\n`);

		for (const [label, value] of this.#facts) {
			process.stdout.write(`${label}: ${value}\n`);
		}

		for (const section of this.#sections) {
			process.stdout.write(`\n--- ${section.title} ---\n`);
			process.stdout.write(text(section));
		}

		if (this.#gates.length > 0) {
			process.stdout.write("\n--- budgets ---\n");

			for (const gate of this.#gates) {
				process.stdout.write(
					`${gate.passed ? "ok  " : "FAIL"} ${gate.label}: ${gate.format(gate.value)} ${describe(gate)}\n`
				);
			}
		}

		this.#writeSummary();
		this.#writeJson();

		if (failed.length > 0) {
			process.stderr.write(
				`\nFAIL: ${failed.map((gate) => gate.label).join(", ")}\n`
			);
			return 1;
		}

		// A report with nothing to fail on is a measurement, not a verdict.
		process.stdout.write(this.#gates.length > 0 ? "\nPASS\n" : "\nReported, not gated\n");
		return 0;
	}

	#writeSummary(): void {
		const path = process.env.GITHUB_STEP_SUMMARY;

		if (!path) {
			return;
		}

		const lines = [`## ${this.name}`, "", this.question, ""];

		for (const [label, value] of this.#facts) {
			lines.push(`**${label}:** ${value}  `);
		}

		for (const section of this.#sections) {
			lines.push("", `### ${section.title}`, "", markdown(section));

			for (const note of section.notes) {
				lines.push("", note);
			}
		}

		if (this.#gates.length > 0) {
			lines.push(
				"",
				"### Budgets",
				"",
				"| Metric | Measured | Budget | |",
				"|---|---|---|---|"
			);

			for (const gate of this.#gates) {
				lines.push(
					`| ${gate.label} | ${gate.format(gate.value)} | ${describe(gate)} | ${gate.passed ? "ok" : "**FAIL**"} |`
				);
			}

			lines.push(
				"",
				"Budgets are ceilings this repository chose, not a standard. They fail the job when a number gets worse; passing one is not a claim that the number is good.",
			);
		}

		appendFileSync(path, `${lines.join("\n")}\n`);
	}

	#writeJson(): void {
		const directory = join(root, "results");
		mkdirSync(directory, { recursive: true });

		const slug = this.name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");

		writeFileSync(
			join(directory, `${slug}.json`),
			`${JSON.stringify(
				{
					name: this.name,
					at: new Date().toISOString(),
					facts: Object.fromEntries(this.#facts),
					sections: this.#sections.map((section) => ({
						title: section.title,
						columns: section.columns,
						rows: section.rows,
					})),
					gates: this.#gates.map((gate) => ({
						label: gate.label,
						value: gate.value,
						budget: gate.budget ?? null,
						passed: gate.passed,
					})),
				},
				undefined,
				"\t"
			)}\n`
		);
	}
}

function describe(gate: Gate): string {
	if (gate.budget === undefined) {
		return "(not gated)";
	}

	if (gate.budget.max !== undefined) {
		return `<= ${gate.format(gate.budget.max)}`;
	}

	return `>= ${gate.format(gate.budget.min ?? Number.NaN)}`;
}

function text(section: Section): string {
	const widths = section.columns.map((column, index) =>
		Math.max(column.length, ...section.rows.map((row) => row[index]?.length ?? 0))
	);

	const line = (cells: readonly string[]): string =>
		cells
			.map((cell, index) =>
				index === 0
					? cell.padEnd(widths[index] ?? 0)
					: cell.padStart(widths[index] ?? 0)
			)
			.join("  ");

	const out = [
		line(section.columns),
		widths.map((width) => "-".repeat(width)).join("  "),
	];

	for (const row of section.rows) {
		out.push(line(row));
	}

	for (const note of section.notes) {
		out.push("", note);
	}

	return `${out.join("\n")}\n`;
}

function markdown(section: Section): string {
	const head = `| ${section.columns.join(" | ")} |`;
	const rule = `|${section.columns.map(() => "---").join("|")}|`;
	const rows = section.rows.map((row) => `| ${row.join(" | ")} |`);

	return [head, rule, ...rows].join("\n");
}
