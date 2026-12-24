/**
 * command — pure parsing of the `/goal` arguments and the status wording.
 */

export const GOAL_USAGE = "Usage: /goal [--max N] <text> | /goal off";

export type GoalCommand =
	| { kind: "status" }
	| { kind: "clear" }
	| { kind: "set"; text: string; maxTurns?: number }
	| { kind: "error"; message: string };

export interface GoalSnapshot {
	text: string;
	maxTurns: number;
	continuations: number;
	status: "active" | "exhausted";
}

export function parseGoalCommand(args: string): GoalCommand {
	const trimmed = args.trim();
	if (!trimmed) return { kind: "status" };
	const lower = trimmed.toLowerCase();
	if (lower === "off" || lower === "clear" || lower === "none") return { kind: "clear" };

	let rest = trimmed;
	let maxTurns: number | undefined;
	if (/^--max\b/.test(rest)) {
		const match = rest.match(/^--max(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/);
		if (!match) return { kind: "error", message: `Invalid --max value. ${GOAL_USAGE}` };
		const value = Number(match[1]);
		if (!Number.isInteger(value) || value < 1) {
			return { kind: "error", message: `--max must be a positive integer. ${GOAL_USAGE}` };
		}
		maxTurns = value;
		rest = (match[2] ?? "").trim();
	}
	if (!rest) return { kind: "error", message: `Missing goal text. ${GOAL_USAGE}` };
	return { kind: "set", text: rest, maxTurns };
}

export function describeGoal(goal: GoalSnapshot | null): string {
	if (!goal) return `No active goal. ${GOAL_USAGE}`;
	if (goal.status === "exhausted") {
		const label = goal.maxTurns === 1 ? "continuation" : "continuations";
		return `Goal not met after ${goal.maxTurns} ${label}: ${goal.text}`;
	}
	return `Goal (${goal.continuations}/${goal.maxTurns} continuations): ${goal.text}`;
}
