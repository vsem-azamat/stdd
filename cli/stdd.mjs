#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { format } from "node:util";
import { CLAUDE_INSTRUCTIONS_MODES } from "../sdk/adapters.mjs";
import { check, doctor } from "./check.mjs";
import { ciCommand } from "./ci.mjs";
import { loadConfig } from "./config.mjs";
import { checkPr, evidence } from "./evidence.mjs";
import {
	KNOWN_CAPABILITIES,
	KNOWN_TOOLS,
	VERSION,
	validateAdapterSelection,
} from "./generated-files.mjs";
import { configure, init, interview } from "./init.mjs";
import {
	appendLedger,
	defer,
	finishTask,
	REVIEW_VIAS,
	resetTask,
	resolveRepoDir,
	startTask,
} from "./ledger.mjs";
import { didYouMean } from "./lib.mjs";
import { policyAdd, policyAllow, policyShow } from "./policy.mjs";
import { recordDocs, recordRun } from "./recorders.mjs";
import { reviewCleanup, reviewGuard, reviewRun, reviewSettle, reviewSubmit } from "./review.mjs";
import { fail } from "./runtime.mjs";
import { scopeCheck, sliceNew } from "./scope.mjs";
import { stats } from "./stats.mjs";
import { status, statusGate, stopHookCmd } from "./status.mjs";
import { redWithoutImpl } from "./without-impl.mjs";
import { workerCollect, workerCreate } from "./worker.mjs";
import { readWorkerMetadata, WORKER_LOCAL_COMMANDS } from "./worker-metadata.mjs";

// --- argument parsing (strict: unknown flags are errors) ---
console.log = (...args) => fs.writeSync(process.stdout.fd, `${format(...args)}\n`);
console.error = (...args) => fs.writeSync(process.stderr.fd, `${format(...args)}\n`);

async function main() {
	const [, , command, ...rest] = process.argv;

	let commandWorker;
	if (command !== "stop-hook") {
		try {
			commandWorker = readWorkerMetadata(process.cwd());
		} catch (err) {
			fail(err.message);
		}
	}
	if (
		commandWorker &&
		command &&
		(!WORKER_LOCAL_COMMANDS.has(command) ||
			(command === "doctor" && (rest.length !== 1 || rest[0] !== "--readiness")) ||
			(command === "status" && !rest.includes("--local")))
	) {
		fail(
			`stdd ${command ?? "command"} is source-checkout-owned and unavailable in a managed gitless worker; ` +
				"run it from the bound source checkout",
		);
	}

	// Ledger commands parse their own arguments (`--` passthrough, repeated
	// positionals) and exit here; the strict generic loop below never sees them.
	if (command === "red" || command === "verify") {
		const sep = rest.indexOf("--");
		if (
			commandWorker &&
			command === "red" &&
			rest.slice(0, sep === -1 ? rest.length : sep).includes("--without-impl")
		) {
			fail(
				"stdd red --without-impl strips the implementation of a git checkout and is unavailable in a managed gitless worker; " +
					"run it from the bound source checkout",
			);
		}
		if (sep === -1 || sep === rest.length - 1) {
			fail(`${command} needs a command: stdd ${command} -- <cmd> [args…]`);
		}
		let withoutImpl = false;
		for (const arg of rest.slice(0, sep)) {
			if (arg === "--without-impl") {
				if (command !== "red") {
					fail(
						'--without-impl is only valid for "stdd red" — a verify runs with the implementation in place',
					);
				}
				withoutImpl = true;
			} else {
				fail(`unexpected argument before --: ${arg}`);
			}
		}
		const cwd = resolveRepoDir(process.cwd());
		if (withoutImpl) return await redWithoutImpl(cwd, rest.slice(sep + 1));
		return await recordRun(cwd, command, rest.slice(sep + 1));
	}
	if (command === "stats") {
		let json = false;
		let since = null;
		const ledgers = [];
		for (let i = 0; i < rest.length; i++) {
			const arg = rest[i];
			if (arg === "--json") {
				json = true;
			} else if (arg === "--since" || arg.startsWith("--since=")) {
				since = arg.includes("=") ? arg.slice("--since=".length) : (rest[++i] ?? "");
				if (!since) fail("--since requires a date, e.g. --since 2026-01-31");
			} else if (arg === "--ledger" || arg.startsWith("--ledger=")) {
				const value = arg.includes("=") ? arg.slice("--ledger=".length) : (rest[++i] ?? "");
				if (!value)
					fail("--ledger requires a path to another checkout's .stdd/ledger.jsonl or worktree");
				// relative to where the user typed it, not to the repository root
				ledgers.push(path.resolve(value));
			} else {
				fail(`unexpected argument: ${arg}`);
			}
		}
		return stats(resolveRepoDir(process.cwd()), { json, since, ledgers });
	}
	if (command === "task") {
		const subcommand = rest[0];
		const cwd = resolveRepoDir(process.cwd());
		if (subcommand === "start") {
			startTask(cwd, rest.slice(1).join(" "));
		} else if (subcommand === "finish") {
			if (rest.length > 1) fail(`unexpected argument: ${rest[1]}`);
			finishTask(cwd);
		} else if (subcommand === "reset") {
			resetTask(cwd, rest.slice(1).join(" ") || null);
		} else {
			fail(`unknown task subcommand "${subcommand ?? ""}" — use start, finish, or reset`);
		}
		return 0;
	}
	if (command === "docs") {
		let reason = null;
		const words = [];
		for (let i = 0; i < rest.length; i++) {
			const arg = rest[i];
			if (arg === "--reason" || arg.startsWith("--reason=")) {
				reason = arg.includes("=") ? arg.slice("--reason=".length) : (rest[++i] ?? "");
				if (!reason) fail("--reason requires a value");
			} else if (arg.startsWith("--")) {
				fail(`unknown flag: ${arg}`);
			} else {
				words.push(arg);
			}
		}
		recordDocs(resolveRepoDir(process.cwd()), words[0], words.slice(1), reason);
		return 0;
	}
	if (command === "note") {
		const text = rest.join(" ").trim();
		if (!text) fail("note needs text: stdd note <text>");
		appendLedger(resolveRepoDir(process.cwd()), { event: "note", text });
		console.log("stdd note: recorded");
		return 0;
	}
	if (command === "defer") {
		const text = rest.join(" ").trim();
		if (!text) fail("defer needs text: stdd defer <what is cut and why>");
		defer(resolveRepoDir(process.cwd()), text);
		return 0;
	}
	if (command === "policy") {
		const subcommand = rest[0];
		if (subcommand !== "add" && subcommand !== "allow" && subcommand !== "show") {
			fail(`unknown policy subcommand "${subcommand ?? ""}" — use show, add, or allow`);
		}
		const cwd = resolveRepoDir(process.cwd());
		if (subcommand === "show") {
			if (rest.length > 1) fail(`unexpected argument: ${rest[1]}`);
			try {
				return policyShow(cwd);
			} catch (err) {
				fail(err.message);
			}
		}
		if (subcommand === "add") {
			const text = rest.slice(1).join(" ").trim();
			if (!text) fail("policy add needs text: stdd policy add <what this project decided>");
			try {
				await policyAdd(cwd, text);
			} catch (err) {
				fail(err.message);
			}
			console.log("stdd policy: note recorded");
			return 0;
		}
		let condition = null;
		for (let i = 2; i < rest.length; i++) {
			const arg = rest[i];
			if (arg === "--when" || arg.startsWith("--when=")) {
				condition = arg.includes("=") ? arg.slice("--when=".length) : (rest[++i] ?? "");
			} else {
				fail(`unexpected argument: ${arg}`);
			}
		}
		try {
			await policyAllow(cwd, rest[1] ?? "", condition ?? "");
		} catch (err) {
			fail(err.message);
		}
		console.log("stdd policy: permission recorded");
		return 0;
	}
	function parseGenericList(value, flag, { noun, example, known }) {
		const values = value.split(",").filter(Boolean);
		if (values.length === 0) fail(`${flag} requires a value, e.g. ${flag} ${example}`);
		const unknown = values.filter((item) => !known.includes(item));
		if (unknown.length > 0) fail(`unknown ${noun}: ${unknown.join(", ")} (known: ${known.join(", ")})`);
		return values;
	}

	function parseScopeFlags(args, startIndex) {
		let frozen = [];
		let allowed = [];
		for (let i = startIndex; i < args.length; i++) {
			const arg = args[i];
			if (arg === "--frozen" || arg.startsWith("--frozen=")) {
				const value = arg.includes("=") ? arg.slice("--frozen=".length) : (args[++i] ?? "");
				frozen = value.split(",").filter(Boolean);
				if (frozen.length === 0) fail("--frozen requires globs, e.g. --frozen docs/**");
			} else if (arg === "--allowed" || arg.startsWith("--allowed=")) {
				const value = arg.includes("=") ? arg.slice("--allowed=".length) : (args[++i] ?? "");
				allowed = value.split(",").filter(Boolean);
				if (allowed.length === 0) fail("--allowed requires globs, e.g. --allowed src/**");
			} else {
				fail(`unexpected argument: ${arg}`);
			}
		}
		return { frozen, allowed };
	}

	if (command === "worker") {
		const subcommand = rest[0];
		if (subcommand !== "create" && subcommand !== "collect") {
			fail(`unknown worker subcommand "${subcommand ?? ""}" — use create or collect`);
		}
		const directory = rest[1];
		if (!directory || directory.startsWith("--")) {
			fail(`worker ${subcommand} needs a directory`);
		}
		if (subcommand === "collect") {
			if (rest.length > 2) fail(`unexpected argument: ${rest[2]}`);
			await workerCollect(resolveRepoDir(process.cwd()), directory);
			return 0;
		}
		const { frozen, allowed } = parseScopeFlags(rest, 2);
		await workerCreate(resolveRepoDir(process.cwd()), directory, frozen, allowed);
		return 0;
	}
	if (command === "slice") {
		if (rest[0] !== "new") {
			fail(`unknown slice subcommand "${rest[0] ?? ""}" — use "stdd slice new"`);
		}
		const { frozen, allowed } = parseScopeFlags(rest, 1);
		sliceNew(resolveRepoDir(process.cwd()), frozen, allowed);
		return 0;
	}
	if (command === "scope") {
		if (rest.length > 0) fail(`unexpected argument: ${rest[0]}`);
		scopeCheck(resolveRepoDir(process.cwd()));
		return 0;
	}
	if (command === "stop-hook") {
		let agent = "claude";
		if (rest.length > 0) {
			if (rest[0] !== "--agent" || !rest[1] || rest.length > 2) {
				fail(`stop-hook accepts only --agent claude|codex`);
			}
			agent = rest[1];
			if (agent !== "claude" && agent !== "codex") fail(`unknown hook agent "${agent}"`);
		}
		// raw cwd: the command resolves the repo itself, softly — a hook must
		// fail open even outside a usable worktree
		stopHookCmd(process.cwd(), agent);
	}
	if (command === "status") {
		const unknown = rest.filter((a) => a !== "--json" && a !== "--gate" && a !== "--local");
		if (unknown.length > 0) fail(`unexpected argument: ${unknown[0]}`);
		if (rest.includes("--gate")) statusGate(resolveRepoDir(process.cwd()));
		status(resolveRepoDir(process.cwd()), rest.includes("--json"), rest.includes("--local"));
		return 0;
	}
	if (command === "review") {
		let via = null;
		let timeout = 600;
		let timeoutSpecified = false;
		const results = [];
		let force = false;
		let reason = null;
		let cleanup = false;
		let settle = false;
		let guard = false;
		let hook = false;
		for (let i = 0; i < rest.length; i++) {
			const arg = rest[i];
			if (arg === "--force") {
				force = true;
			} else if (arg === "--settle") {
				settle = true;
			} else if (arg === "--guard") {
				guard = true;
			} else if (arg === "--hook") {
				hook = true;
			} else if (arg === "--reason" || arg.startsWith("--reason=")) {
				reason = arg.includes("=") ? arg.slice("--reason=".length) : (rest[++i] ?? "");
				if (!reason) fail("--reason requires the text explaining what the extra round should settle");
			} else if (arg === "--cleanup") {
				cleanup = true;
			} else if (arg === "--via" || arg.startsWith("--via=")) {
				via = arg.includes("=") ? arg.slice("--via=".length) : (rest[++i] ?? "");
				if (!via) fail(`--via requires a value (${REVIEW_VIAS.join(", ")})`);
			} else if (arg === "--timeout" || arg.startsWith("--timeout=")) {
				const value = arg.includes("=") ? arg.slice("--timeout=".length) : (rest[++i] ?? "");
				timeoutSpecified = true;
				timeout = Number(value);
				// integer seconds, bounded: spawnSync needs a sane uint32 of
				// milliseconds, and a parse-time failure must precede any side
				// effect (request event, brief file)
				if (!/^\d+$/.test(value) || !Number.isInteger(timeout) || timeout < 1 || timeout > 86_400)
					fail("--timeout requires whole seconds between 1 and 86400, e.g. --timeout 600");
			} else if (arg === "--result" || arg.startsWith("--result=")) {
				const result = arg.includes("=") ? arg.slice("--result=".length) : (rest[++i] ?? "");
				if (!result) fail("--result requires a file path or - for stdin");
				results.push(result);
			} else {
				fail(`unexpected argument: ${arg}`);
			}
		}
		if (guard) {
			if (rest.length > (hook ? 2 : 1)) {
				fail("--guard only answers whether a review is in flight and takes no flag but --hook");
			}
			// raw cwd: the guard resolves the repo itself, softly — a hook must
			// fail open outside a usable checkout and must create no state
			return reviewGuard(process.cwd(), { hook });
		}
		if (hook) fail("--hook reads the Claude Code hook payload and belongs with --guard");
		const cwd = resolveRepoDir(process.cwd());
		if (settle) {
			if (results.length || via !== null || timeoutSpecified || force || reason !== null || cleanup) {
				fail(
					"--settle records an advisory settlement from the ledger alone and cannot be combined with --via, --result, --cleanup, --force, --reason, or --timeout",
				);
			}
			return reviewSettle(cwd);
		}
		if (cleanup) {
			if (results.length || via !== null || timeoutSpecified || force || reason !== null) {
				fail("--cleanup cancels open review requests and cannot be combined with dispatch flags");
			}
			return (await reviewCleanup(cwd)) ? 0 : 1;
		} else if (results.length) {
			if (via !== null) fail("--result grades an existing request — --via belongs to the dispatch call");
			if (timeoutSpecified || force || reason !== null) {
				fail(
					"--result grades an existing request — --timeout, --force, and --reason belong to the dispatch call",
				);
			}
			return await reviewSubmit(cwd, loadConfig(cwd), results);
		} else {
			// spending a round past the budget is a decision, so it carries its
			// own justification; a reason without --force decides nothing
			if (force && reason === null) {
				fail("--force spends a review round past the budget — say why with --reason <text>");
			}
			if (!force && reason !== null) {
				fail("--reason records why a round was forced — it belongs with --force");
			}
			return await reviewRun(cwd, via, timeout, reason);
		}
	}
	let tools = null;
	let claudeInstructionsArg;
	let baseRefArg = null;
	let prArg = null;
	let readinessOnly = false;
	let hooksFlag = false;
	let capabilitiesArg = null;
	let sessionHookFlag = false;
	let stopHookFlag = false;
	let reviewViaArg = null;
	let maxRoundsArg = null;
	let guardHookArg = null;
	let interviewFlag = false;
	let watchFlag = false;
	let intervalArg = 15;
	let timeoutArg = 1800;

	// Normalize attached values structurally; only the parsedArg branches below
	// decide which flags accept values, preserving boolean and unknown-flag errors.
	const GENERIC_ATTACHED_VALUE = /^(--[^=]+)=([\s\S]*)$/u;
	const positional = [];
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i];
		const valueMatch = GENERIC_ATTACHED_VALUE.exec(arg);
		const parsedArg = valueMatch?.[1] ?? arg;
		const parsedValue = valueMatch?.[2] ?? rest[i + 1] ?? "";
		const parsedValueIndex = valueMatch ? i : i + 1;
		// Valued flags compare parsedArg and explicitly consume parsedValueIndex;
		// boolean flags compare raw arg, so --hooks=yes remains unknown.
		if (parsedArg === "--base") {
			if (command !== "check-pr" && command !== "evidence") {
				fail(`--base is only valid for "stdd check-pr" and "stdd evidence"`);
			}
			i = parsedValueIndex;
			baseRefArg = parsedValue;
			if (!baseRefArg) fail("--base requires a git ref, e.g. --base origin/main");
		} else if (arg === "--hooks") {
			if (command !== "init") fail(`--hooks is only valid for "stdd init"`);
			hooksFlag = true;
		} else if (arg === "--session-hook") {
			if (command !== "init") fail(`--session-hook is only valid for "stdd init"`);
			sessionHookFlag = true;
		} else if (arg === "--stop-hook") {
			if (command !== "init" && command !== "configure") {
				fail(`--stop-hook is only valid for "stdd init" and "stdd configure"`);
			}
			stopHookFlag = true;
		} else if (parsedArg === "--review-via") {
			if (command !== "configure") fail(`--review-via is only valid for "stdd configure"`);
			i = parsedValueIndex;
			reviewViaArg = parsedValue;
			if (!REVIEW_VIAS.includes(reviewViaArg)) {
				fail(`--review-via must be one of: ${REVIEW_VIAS.join(", ")}`);
			}
		} else if (parsedArg === "--max-rounds") {
			if (command !== "configure") fail(`--max-rounds is only valid for "stdd configure"`);
			i = parsedValueIndex;
			const value = parsedValue;
			maxRoundsArg = Number(value);
			if (!/^\d+$/.test(value) || !Number.isSafeInteger(maxRoundsArg)) {
				fail("--max-rounds requires a non-negative safe integer (0 = unlimited)");
			}
		} else if (parsedArg === "--guard-hook") {
			if (command !== "configure") fail(`--guard-hook is only valid for "stdd configure"`);
			i = parsedValueIndex;
			if (!["on", "off", "true", "false"].includes(parsedValue)) {
				fail("--guard-hook must be on or off (wires or removes the Claude Code edit guard)");
			}
			guardHookArg = parsedValue === "on" || parsedValue === "true";
		} else if (arg === "--interview") {
			if (command !== "init") fail(`--interview is only valid for "stdd init"`);
			interviewFlag = true;
		} else if (parsedArg === "--capabilities") {
			if (command !== "init" && command !== "configure") {
				fail(`--capabilities is only valid for "stdd init" and "stdd configure"`);
			}
			i = parsedValueIndex;
			capabilitiesArg = parseGenericList(parsedValue, "--capabilities", {
				noun: "capability(ies)",
				example: "subagents,worktrees",
				known: KNOWN_CAPABILITIES,
			});
		} else if (arg === "--readiness") {
			if (command !== "doctor") fail(`--readiness is only valid for "stdd doctor"`);
			readinessOnly = true;
		} else if (arg === "--watch") {
			if (command !== "ci") fail(`--watch is only valid for "stdd ci"`);
			watchFlag = true;
		} else if (parsedArg === "--interval") {
			if (command !== "ci") fail(`--interval is only valid for "stdd ci"`);
			i = parsedValueIndex;
			const value = parsedValue;
			intervalArg = Number(value);
			if (!Number.isFinite(intervalArg) || intervalArg < 0) {
				fail("--interval requires seconds, e.g. --interval 15");
			}
		} else if (parsedArg === "--timeout") {
			if (command !== "ci") fail(`--timeout is only valid for "stdd ci"`);
			i = parsedValueIndex;
			const value = parsedValue;
			timeoutArg = Number(value);
			if (!Number.isFinite(timeoutArg) || timeoutArg < 0) {
				fail("--timeout requires seconds, e.g. --timeout 1800");
			}
		} else if (parsedArg === "--pr") {
			if (command !== "check-pr") fail(`--pr is only valid for "stdd check-pr"`);
			i = parsedValueIndex;
			prArg = parsedValue;
			if (!prArg) fail("--pr requires a PR number, or . for the current branch's PR");
		} else if (parsedArg === "--tools") {
			if (command !== "init") fail(`--tools is only valid for "stdd init"`);
			i = parsedValueIndex;
			tools = parseGenericList(parsedValue, "--tools", {
				noun: "tool(s)",
				example: "claude,codex,pi",
				known: KNOWN_TOOLS,
			});
			try {
				tools = validateAdapterSelection("tools", tools, KNOWN_TOOLS, {
					nonEmpty: true,
				});
			} catch (err) {
				fail(`--tools ${err.message.replace(/^tools /, "")}`);
			}
		} else if (parsedArg === "--claude-instructions") {
			if (command !== "init") fail(`--claude-instructions is only valid for "stdd init"`);
			i = parsedValueIndex;
			claudeInstructionsArg = parsedValue;
			if (!CLAUDE_INSTRUCTIONS_MODES.includes(claudeInstructionsArg)) {
				fail(`--claude-instructions must be one of: ${CLAUDE_INSTRUCTIONS_MODES.join(", ")}`);
			}
		} else if (arg.startsWith("--")) {
			fail(`unknown flag: ${arg}`);
		} else {
			positional.push(arg);
		}
	}
	if (positional.length > 1) fail(`unexpected argument: ${positional[1]}`);
	const targetDir = path.resolve(positional[0] ?? ".");

	switch (command) {
		case "init": {
			if (
				interviewFlag &&
				(tools ||
					claudeInstructionsArg ||
					capabilitiesArg ||
					hooksFlag ||
					sessionHookFlag ||
					stopHookFlag)
			) {
				fail("--interview replaces the other init flags — drop them and answer the questions instead");
			}
			const opts = interviewFlag
				? await interview()
				: {
						tools: tools ?? KNOWN_TOOLS,
						claudeInstructions: claudeInstructionsArg,
						hooks: hooksFlag,
						sessionHook: sessionHookFlag,
						stopHook: stopHookFlag,
						capabilitiesList: capabilitiesArg,
					};
			await init(targetDir, opts);
			break;
		}
		case "configure":
			await configure(targetDir, {
				capabilitiesList: capabilitiesArg,
				reviewVia: reviewViaArg,
				maxRounds: maxRoundsArg,
				guardHook: guardHookArg,
				stopHook: stopHookFlag,
			});
			break;
		case "check":
			check(targetDir);
			break;
		case "doctor":
			await doctor(targetDir, readinessOnly);
			break;
		case "check-pr":
			checkPr(positional[0], baseRefArg, prArg);
			break;
		case "evidence":
			// Without an explicit dir, evidence anchors to the repo like the
			// recorders — its config and ledger live at the root .stdd/.
			evidence(positional[0] ? targetDir : resolveRepoDir(process.cwd()), baseRefArg);
			break;
		case "ci":
			await ciCommand(positional[0] ?? null, watchFlag, intervalArg, timeoutArg);
			break;
		case "--version":
		case "version":
			console.log(VERSION);
			break;
		default: {
			if (command) {
				const guess = didYouMean(command, [
					"init",
					"configure",
					"check",
					"check-pr",
					"evidence",
					"doctor",
					"status",
					"stats",
					"task",
					"docs",
					"red",
					"verify",
					"note",
					"defer",
					"policy",
					"slice",
					"worker",
					"scope",
					"review",
					"ci",
					"version",
				]);
				console.error(`stdd: unknown command "${command}"${guess ? ` — did you mean "${guess}"?` : ""}`);
			}
			console.log(
				"Usage: stdd <init|configure|check|check-pr|evidence|doctor|task|status|stats|ci|docs|red|verify|note|defer|policy|slice|worker|scope|review|stop-hook> " +
					"[dir|pr-body-file|pr] [--tools claude,codex,pi] [--claude-instructions claude-md|agents-md] [--hooks] " +
					"[--session-hook] [--interview] [--base <ref>] " +
					"[--pr <n|.>] [--watch] [--readiness] [--json] [--gate] [--local] [--reason <why>] " +
					"[--capabilities <list>] [--via subagent|codex|claude] [--review-via <route>] " +
					"[--max-rounds <n>] [--guard-hook on|off] [--stop-hook] [--cleanup] [--settle] [--guard [--hook]] [--force] [--result <file|->] " +
					"[--frozen <globs>] [--allowed <globs>] [--when <condition>] [--interval <s>] [--timeout <s>] " +
					"[--since <date>] [--ledger <path>] [--without-impl] [-- <cmd>]",
			);
			return command ? 1 : 0;
		}
	}
	return 0;
}

try {
	process.exitCode = await main();
} catch (error) {
	console.error(`stdd: ${error?.message ?? String(error)}`);
	process.exitCode = 1;
}
