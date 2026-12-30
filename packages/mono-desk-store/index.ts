import { loadSqlite as loadStoreSqlite, sqliteUnavailableMessage } from "@hs1n/mono-store-kit";

export { BUSY_TIMEOUT_MS, clean, type SchemaTooNew, schemaTooNew } from "@hs1n/mono-store-kit";
export {
	type AcceptedCommands,
	type AnsweredBy,
	DESK_DIR_NAME,
	DESK_FILE_NAME,
	type Decision,
	type DecisionDialog,
	type DecisionRevision,
	type DecisionStatus,
	DeskError,
	type DeskMark,
	DeskSession,
	DeskStore,
	defaultDeskPath,
	type Goal,
	type GoalCriterion,
	GoalOwnedError,
	type GoalPatch,
	type GoalStatus,
	type GoalVerdict,
	type GoalVerdictRecord,
	type GoalVerdictValue,
	isUndoable,
	LIMITS,
	type NewDecision,
	type NewGoal,
	OPEN_LIMITS,
	type OpenDeskOptions,
	openDesk,
	type PruneResult,
	ROLE_PATTERN,
	SESSION_STALE_MS,
	type SessionInput,
	type SessionStatus,
	UNDO_MS,
	type WithdrawnBy,
	type Workstream,
	type WorkstreamEvent,
	type WorkstreamNews,
	type WorkstreamPatch,
	type WorkstreamStatus,
	type WorkstreamWriter,
} from "./store.js";

const PACKAGE_NAME = "mono-desk-store";

export const SQLITE_UNAVAILABLE = sqliteUnavailableMessage(PACKAGE_NAME);

/** `node:sqlite`, loaded once per process for this package. */
export function loadSqlite() {
	return loadStoreSqlite(PACKAGE_NAME);
}
