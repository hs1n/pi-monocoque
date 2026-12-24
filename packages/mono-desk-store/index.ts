export { DESK_DIR_NAME, DESK_FILE_NAME, defaultDeskPath } from "./paths.js";
export {
	applyRemove,
	applySetup,
	BLOCK_BEGIN,
	BLOCK_END,
	DEFAULT_LIST_KEY,
	DEFAULT_TRIAGE_KEY,
	describeRemove,
	describeSetup,
	isUpToDate,
	planRemove,
	planSetup,
	type RemovePlan,
	reloadTmux,
	type SetupOptions,
	type SetupPlan,
	splitBlock,
	tmuxConfPath,
} from "./setup.js";
export { loadSqlite, SQLITE_UNAVAILABLE } from "./sqlite.js";
export {
	type AnsweredBy,
	BUSY_TIMEOUT_MS,
	type Decision,
	type DecisionStatus,
	DeskError,
	DeskStore,
	LIMITS,
	type NewDecision,
	type OpenDeskOptions,
	openDesk,
	type Workstream,
	type WorkstreamPatch,
	type WorkstreamStatus,
} from "./store.js";
export { clean } from "./text.js";
