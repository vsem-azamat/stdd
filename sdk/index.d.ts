export interface StddCapabilities {
	subagents: boolean;
	crossCli: boolean;
	worktrees: boolean;
}

export interface StddConfig {
	forbiddenArtifacts: string[];
	canonicalDocs: string[];
	temporalPhrases: string[];
	readiness: { required: Array<{ path: string; hint?: string }> };
	contentRules: Array<{
		name: string;
		files: string;
		forbid?: string;
		require?: string;
		message?: string;
		newFilesOnly?: boolean;
	}>;
	projectLog: { enabled: boolean };
	capabilities: StddCapabilities;
	review: {
		via: "subagent" | "codex" | "claude";
		maxRounds: number;
		preflight: string[];
		briefExclude: string[];
		riskPaths: string[];
		guardHook: boolean;
	};
	baseRef?: string;
	redPattern?: string | null;
	branchPattern?: string | null;
}

export type StddConfigInput = Partial<Omit<StddConfig, "capabilities" | "projectLog" | "review">> & {
	capabilities?: Partial<StddCapabilities>;
	projectLog?: Partial<StddConfig["projectLog"]>;
	review?: Partial<StddConfig["review"]>;
};

export type DeepReadonly<T> =
	T extends ReadonlyArray<infer Item>
		? ReadonlyArray<DeepReadonly<Item>>
		: T extends object
			? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
			: T;

export const STDD_VERSION: string;
export const DEFAULT_CONFIG: DeepReadonly<StddConfig>;
export interface AgentAdapter {
	readonly id: string;
	readonly skillRoot: string;
	readonly instructionsFile: string;
	readonly snippetFile: string;
	readonly explicitPrefix: string;
	readonly hooksFile: string;
	readonly crossCliReviewVia?: "codex" | "claude" | null;
}
export const AGENT_ADAPTERS: DeepReadonly<Record<"claude" | "codex" | "pi", AgentAdapter>>;
export function defineAgentAdapter(adapter: AgentAdapter): DeepReadonly<AgentAdapter>;
export function getAgentAdapter(id: string): AgentAdapter;
export function renderAgentSkill(input: {
	adapter?: string | AgentAdapter;
	name: string;
	description: string;
	when?: string;
	body: string;
	stamp: string;
}): string;
export type ClaudeInstructionsMode = "claude-md" | "agents-md";
export const CLAUDE_INSTRUCTIONS_MODES: readonly ClaudeInstructionsMode[];
export const DEFAULT_CLAUDE_INSTRUCTIONS: ClaudeInstructionsMode;
export interface InstructionFilePlanEntry {
	/** The host whose instructions and snippet paths this entry uses. */
	tool: string;
	instructionsFile: string;
	snippetFile: string;
	/** The adapter whose invocation form the section is rendered with. */
	renderAdapter: string;
	/** Further hosts the same section serves, rendered in their forms too. */
	alsoFor: string[];
}
export function planInstructionFiles(
	tools: readonly string[],
	claudeInstructions?: ClaudeInstructionsMode,
): InstructionFilePlanEntry[];
export function renderAgentInstructions(input: {
	adapter: string | AgentAdapter;
	/** Only `["claude"]` alongside the `codex` adapter is supported. */
	alsoFor?: readonly string[];
	stamp: string;
	npmRunner: string;
	crossCli: boolean;
	/** Whether the profile can dispatch a reviewer; `false` leaves the review step out. Default `true`. */
	dispatch?: boolean;
	projectLogEnabled?: boolean;
}): string;
export function assertSkillName(name: string, label?: string): string;
export function isPrintableSingleLine(value: unknown): value is string;
export function assertPrintableSingleLine(value: unknown, label?: string): string;
export function resolveRepoPath(root: string, relative: string, label?: string): string;
export function resolveWritableRepoPath(root: string, relative: string, label?: string): string;
export function deriveLoopState(
	events: Array<Record<string, unknown>>,
	currentSnapshot: string,
	nonDocChanged?: boolean,
): {
	lastRedIdx: number;
	redEvent: Record<string, unknown> | null;
	redLegacy: boolean;
	recordedVerify: Record<string, unknown> | null;
	verifyEvent: Record<string, unknown> | null;
	verifyStale: boolean;
	implementationObserved: boolean;
	loop: {
		red: Record<string, unknown> & { done: boolean };
		impl: { done: boolean };
		verify: Record<string, unknown> & { done: boolean; stale?: boolean };
	};
};
export function deriveTaskState(events: unknown):
	| { state: "legacy"; task: null }
	| { state: "idle"; task: null; boundary: Record<string, unknown> }
	| {
			state: "invalid";
			task: null;
			boundary: unknown;
			reason: string;
	  }
	| {
			state: "active";
			task: {
				id: string;
				name: string;
				branch: string | undefined;
				startedAt: string | undefined;
				planBaseline: string | null;
			};
			boundary: Record<string, unknown>;
	  };
export function scopeTaskEvents(events: unknown): {
	state: ReturnType<typeof deriveTaskState>;
	events: Array<Record<string, unknown>>;
};
export function mergeConfig(config: StddConfigInput): StddConfig;
export function extractDocPaths(content: string): string[];
export function parseLedger(text: string): Array<Record<string, unknown>>;
export function parsePlan(text: string): {
	items: Array<{
		line: number;
		checked: boolean;
		text: string;
		red: string | null;
		review: boolean;
	}>;
	deferred: string[];
	mode: "inline" | "delegated" | null;
};
export function sha256(content: string | Uint8Array): string;
