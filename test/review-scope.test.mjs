// What a review looks at: the narrowed follow-up, the second reviewer on risk
// paths, and the small edits an approval survives without a new round.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mergeConfig, parseLedger } from "../cli/lib.mjs";
import { makeTempDir } from "./helpers/tmp.mjs";

const exec = promisify(execFile);
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli", "stdd.mjs");
const SUITE_TMP_ROOT = makeTempDir("stdd-review-scope-suite-");
process.env.TMPDIR = SUITE_TMP_ROOT;
after(() => {
	fs.rmSync(SUITE_TMP_ROOT, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
});

const tmpDir = () => makeTempDir("stdd-review-scope-");

async function run(dir, args, env = {}) {
	try {
		const { stdout, stderr } = await exec("node", [CLI, ...args], {
			cwd: dir,
			env: { ...process.env, ...env },
		});
		return { code: 0, stdout, stderr };
	} catch (err) {
		return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
	}
}

const RISK = { review: { via: "subagent", riskPaths: ["billing/**"] } };

/** A branch that changed a.js, b.js, c.js, and the spec; billing/ exists unchanged. */
async function repo(config = {}) {
	const dir = tmpDir();
	const git = (...args) =>
		exec("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args]);
	const write = (name, text) => {
		fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
		fs.writeFileSync(path.join(dir, name), text);
	};
	await git("init", "-q", "-b", "main");
	write(
		".stdd/config.json",
		JSON.stringify({
			baseRef: "main",
			capabilities: { subagents: true, crossCli: true, worktrees: true },
			canonicalDocs: ["docs/**/*.md"],
			...config,
		}),
	);
	for (const name of ["a", "b", "c", "d", "e", "f", "g"]) write(`${name}.js`, `// ${name} base\n`);
	write("billing/charge.js", "// charge base\n");
	write("docs/spec.md", "# Spec\n\nBase sentence.\n");
	await git("add", ".");
	await git("commit", "-qm", "base");
	await git("checkout", "-qb", "feature");
	for (const name of ["a", "b", "c"]) write(`${name}.js`, `// ${name.toUpperCase()}_FIRST\n`);
	write("docs/spec.md", "# Spec\n\nSPEC_FIRST sentence.\n");
	await git("add", ".");
	await git("commit", "-qm", "change");
	write(".stdd/plan.md", "# P\n\n- [ ] closing review [review:]\n");
	return { dir, git, write };
}

function ledger(dir) {
	const file = path.join(dir, ".stdd", "ledger.jsonl");
	return fs.existsSync(file) ? parseLedger(fs.readFileSync(file, "utf8")) : [];
}
const events = (dir, name) => ledger(dir).filter((event) => event.event === name);

async function dispatch(dir, extra = []) {
	const res = await run(dir, ["review", "--via", "subagent", ...extra]);
	assert.equal(res.code, 0, res.stdout + res.stderr);
	return {
		stdout: res.stdout,
		brief: fs.readFileSync(res.stdout.match(/brief written to (\S+)/)[1], "utf8"),
	};
}

function resultFile(findings, summary = "s") {
	const file = path.join(tmpDir(), "result.json");
	fs.writeFileSync(file, JSON.stringify({ summary, findings }));
	return file;
}

const grade = (dir, ...results) =>
	run(dir, ["review", ...results.flatMap((findings) => ["--result", resultFile(findings)])]);

const blocking = (file, message = "wrong") => ({ severity: "blocking", path: file, message });
const advisory = (file, message = "rename") => ({ severity: "advisory", path: file, message });

function section(brief, heading) {
	const start = brief.indexOf(`\n${heading}`);
	assert.ok(start >= 0, `${heading} is in the brief`);
	const end = brief.indexOf("\n## ", start + 4);
	return brief.slice(start, end < 0 ? brief.length : end);
}
const prose = (text) => text.replaceAll(/\s+/g, " ");
const NOT_SHOWN = "(unchanged since the last verdict — not shown)";

// --- the narrowed follow-up ---

test("a repeat review shows the moved files and the files a finding names, and marks the rest", async () => {
	const { dir, write } = await repo();
	write("old-untracked.js", "// UNTRACKED_OLD\n");
	const first = await dispatch(dir);
	assert.match(first.brief, /A_FIRST[\s\S]*B_FIRST[\s\S]*C_FIRST/);
	assert.ok(!first.brief.includes(NOT_SHOWN), "a first review shows everything");
	assert.equal((await grade(dir, [blocking("a.js"), blocking("./b.js")])).code, 1);

	write("a.js", "// A_SECOND\n");
	write("new-untracked.js", "// UNTRACKED_NEW\n");
	const { brief } = await dispatch(dir);
	const diff = section(brief, "## Diff");
	assert.match(diff, /A_SECOND/, "a moved file is shown");
	assert.match(diff, /B_FIRST/, "a file a finding names is shown even when it did not move");
	assert.doesNotMatch(brief, /C_FIRST/, "an unchanged file nobody named is not");
	assert.doesNotMatch(section(brief, "## Spec delta"), /SPEC_FIRST/);
	assert.match(section(brief, "## Spec delta"), /no canonical docs changed since the last verdict/);
	const manifest = section(brief, "## Changed files");
	assert.ok(manifest.includes(`M\tc.js ${NOT_SHOWN}`), manifest);
	assert.ok(manifest.includes(`A?\told-untracked.js ${NOT_SHOWN}`), manifest);
	assert.match(manifest, /^M\ta\.js$/m);
	assert.match(manifest, /^M\tb\.js$/m);
	assert.match(brief, /UNTRACKED_NEW/);
	assert.doesNotMatch(brief, /UNTRACKED_OLD/);
	assert.match(prose(section(brief, "## Follow-up review")), /what moved since .* depends on it/);
});

test("a repeat review keeps a moved spec file in the spec delta", async () => {
	const { dir, write } = await repo();
	await dispatch(dir);
	await grade(dir, [blocking("a.js")]);
	write("docs/spec.md", "# Spec\n\nSPEC_SECOND sentence.\n");
	const { brief } = await dispatch(dir);
	assert.match(section(brief, "## Spec delta"), /SPEC_SECOND/);
});

test("a file that returned to its base content is named, since no diff can show it", async () => {
	const { dir, write } = await repo();
	await dispatch(dir);
	await grade(dir, [blocking("a.js")]);
	write("c.js", "// c base\n");
	const { brief } = await dispatch(dir);
	assert.match(prose(section(brief, "## Follow-up review")), /back to its base content: c\.js/);
});

test("a revert as the only movement leaves the whole change shown", async () => {
	const { dir, write } = await repo();
	await dispatch(dir);
	await grade(dir, [{ severity: "blocking", message: "UNLOCATED" }]);
	write("c.js", "// c base\n");
	const { brief } = await dispatch(dir);
	assert.match(section(brief, "## Diff"), /A_FIRST[\s\S]*B_FIRST/);
	assert.ok(!brief.includes(NOT_SHOWN));
	assert.match(prose(section(brief, "## Follow-up review")), /back to its base content: c\.js/);
});

test("the brief is whole again when the plan changed, digests are missing, or nothing is left to show", async (t) => {
	await t.test("plan edited", async () => {
		const { dir, write } = await repo();
		await dispatch(dir);
		await grade(dir, [blocking("a.js")]);
		write("a.js", "// A_SECOND\n");
		write(".stdd/plan.md", "# P\n\nA new rule.\n\n- [ ] closing review [review:]\n");
		const { brief } = await dispatch(dir);
		assert.match(brief, /C_FIRST/);
		assert.match(brief, /## Follow-up review/);
		assert.match(brief, /## Prior review findings/);
	});
	await t.test("no digests", async () => {
		const { dir, write } = await repo();
		await dispatch(dir);
		await grade(dir, [blocking("a.js")]);
		const file = path.join(dir, ".stdd", "ledger.jsonl");
		const lines = ledger(dir).map((event) => {
			if (event.event === "review") delete event.files;
			return JSON.stringify(event);
		});
		fs.writeFileSync(file, `${lines.join("\n")}\n`);
		write("a.js", "// A_SECOND\n");
		assert.match((await dispatch(dir)).brief, /C_FIRST/);
	});
	await t.test("nothing moved and no file named", async () => {
		const { dir } = await repo();
		await dispatch(dir);
		await grade(dir, [{ severity: "blocking", message: "UNLOCATED" }]);
		const { brief } = await dispatch(dir);
		assert.match(brief, /C_FIRST/);
		assert.match(brief, /UNLOCATED/);
	});
});

test("a review after an approval is narrowed to what moved, without old findings", async () => {
	const { dir, write } = await repo();
	await dispatch(dir);
	assert.equal((await grade(dir, [advisory("b.js", "OLD_ADVISORY")])).code, 0);
	write("a.js", "// A_SECOND\n");
	const { brief } = await dispatch(dir);
	assert.match(section(brief, "## Diff"), /A_SECOND/);
	assert.doesNotMatch(brief, /B_FIRST|C_FIRST|OLD_ADVISORY|## Prior review findings/);
	assert.match(prose(section(brief, "## Follow-up review")), /approved/);
});

test("the no-test rule blocks by consequence", async () => {
	const { dir } = await repo();
	const rubric = prose(section((await dispatch(dir)).brief, "## Code quality rubric"));
	assert.match(rubric, /A sentence the code contradicts is a blocking finding named `docs ≠ code`/);
	assert.match(
		rubric,
		/no proving test is blocking only where a silent regression would cost money, access, or data, or break an external API; otherwise it is advisory/,
	);
});

// --- two reviewers on risk paths ---

test("mergeConfig validates review.riskPaths", () => {
	assert.deepEqual(mergeConfig({}).review.riskPaths, []);
	assert.deepEqual(mergeConfig({ review: { riskPaths: ["a/**"] } }).review.riskPaths, ["a/**"]);
	assert.throws(() => mergeConfig({ review: { riskPaths: "a/**" } }), /review\.riskPaths/);
	assert.throws(() => mergeConfig({ review: { riskPaths: ["a\nb"] } }), /review\.riskPaths/);
});

test("a change outside the risk paths asks for one reviewer", async () => {
	const { dir } = await repo(RISK);
	const { stdout, brief } = await dispatch(dir);
	assert.doesNotMatch(stdout, /two/i);
	assert.doesNotMatch(brief, /## Reviewer tasks/);
	assert.equal(events(dir, "review-request")[0].reviewers, undefined);
	const two = await grade(dir, [], []);
	assert.equal(two.code, 1);
	assert.match(two.stderr, /asked for 1 reviewer/);
	assert.equal(events(dir, "review").length, 0, "the request stays open");
	assert.equal((await grade(dir, [])).code, 0);
});

test("a risk path gets two subagent reviewers whose findings make one verdict", async () => {
	const { dir, write } = await repo(RISK);
	write("billing/charge.js", "// CHARGE_FIRST\n");
	const { stdout, brief } = await dispatch(dir);
	assert.match(stdout, /two fresh READ-ONLY reviewers/);
	assert.match(stdout, /Your reviewer task: spec/);
	assert.match(stdout, /Your reviewer task: risk/);
	assert.match(stdout, /--result <file> --result <file>/);
	const tasks = section(brief, "## Reviewer tasks");
	assert.match(tasks, /billing\/charge\.js/);
	assert.doesNotMatch(tasks, /a\.js/, "only the matching paths are listed");
	assert.deepEqual(events(dir, "review-request")[0].reviewers, ["spec", "risk"]);

	const one = await grade(dir, []);
	assert.equal(one.code, 1);
	assert.match(one.stderr, /asked for 2 reviewers/);
	const same = resultFile([]);
	const aliases = tmpDir();
	fs.symlinkSync(same, path.join(aliases, "symlink.json"));
	fs.linkSync(same, path.join(aliases, "hardlink.json"));
	for (const alias of [same, path.join(aliases, "symlink.json"), path.join(aliases, "hardlink.json")]) {
		const twice = await run(dir, ["review", "--result", same, "--result", alias]);
		assert.equal(twice.code, 1);
		assert.match(twice.stderr, /same result/);
	}
	assert.equal(events(dir, "review").length, 0, "nothing recorded by either refusal");

	const graded = await grade(
		dir,
		[advisory("a.js", "FROM_SPEC")],
		[blocking("billing/charge.js", "FROM_RISK")],
	);
	assert.equal(graded.code, 1, graded.stdout + graded.stderr);
	const [review] = events(dir, "review");
	assert.equal(review.verdict, "changes-requested");
	assert.deepEqual(
		review.findings.map((finding) => finding.message),
		["FROM_SPEC", "FROM_RISK"],
	);
	assert.equal(events(dir, "review").length, 1);

	write("billing/charge.js", "// CHARGE_SECOND\n");
	const next = await dispatch(dir);
	assert.doesNotMatch(next.brief, /## Reviewer tasks/, "checking the fixes takes one reviewer");
	assert.equal(events(dir, "review-request").at(-1).reviewers, undefined);
});

test("a risk path first touched after a single-reviewer verdict still gets two", async () => {
	const { dir, write } = await repo(RISK);
	await dispatch(dir);
	assert.equal((await grade(dir, [])).code, 0);
	write("billing/charge.js", "// CHARGE_LATE\n");
	const { brief } = await dispatch(dir);
	assert.match(section(brief, "## Reviewer tasks"), /billing\/charge\.js/);
	assert.deepEqual(events(dir, "review-request").at(-1).reviewers, ["spec", "risk"]);
});

test("one malformed result of two is an error verdict", async () => {
	const { dir, write } = await repo(RISK);
	write("billing/charge.js", "// CHARGE_FIRST\n");
	await dispatch(dir);
	const bad = path.join(tmpDir(), "bad.json");
	fs.writeFileSync(bad, "not json");
	const res = await run(dir, [
		"review",
		"--result",
		resultFile([blocking("a.js", "SURVIVOR")]),
		"--result",
		bad,
	]);
	assert.equal(res.code, 2);
	assert.match(res.stderr, /SURVIVOR/, "findings that did arrive are printed");
	const [review] = events(dir, "review");
	assert.equal(review.verdict, "error");
	assert.equal(review.findings, undefined);
});

/**
 * A reviewer CLI stand-in. Each process records its input, waits until both
 * have started, and answers by task, so a sequential dispatch never finishes.
 */
function pairStub(answers) {
	const seen = tmpDir();
	const bin = path.join(tmpDir(), "reviewer-stub.mjs");
	fs.writeFileSync(
		bin,
		`#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const input = fs.readFileSync(0, "utf8");
const task = /^Your reviewer task: (\\w+)/.exec(input)?.[1] ?? "none";
fs.writeFileSync(path.join(${JSON.stringify(seen)}, task), input);
const until = Date.now() + 20_000;
while (fs.readdirSync(${JSON.stringify(seen)}).length < 2) {
	if (Date.now() > until) process.exit(9);
	await new Promise((resolve) => setTimeout(resolve, 20));
}
const answer = ${JSON.stringify(answers)}[task];
if (answer === undefined) process.exit(3);
const out = process.argv.indexOf("--output-last-message");
if (out > 0) fs.writeFileSync(process.argv[out + 1], answer);
else process.stdout.write(answer);
`,
	);
	fs.chmodSync(bin, 0o755);
	return { bin, seen };
}

for (const [via, envName] of [
	["codex", "STDD_CODEX_BIN"],
	["claude", "STDD_CLAUDE_BIN"],
]) {
	test(`a risk path runs two ${via} reviewers at the same time`, async () => {
		const { dir, write } = await repo(RISK);
		write("billing/charge.js", "// CHARGE_FIRST\n");
		const { bin, seen } = pairStub({
			spec: JSON.stringify({ summary: "spec ok", findings: [] }),
			risk: JSON.stringify({ summary: "risk bad", findings: [blocking("billing/charge.js")] }),
		});
		const res = await run(dir, ["review", "--via", via], { [envName]: bin });
		assert.equal(res.code, 1, res.stdout + res.stderr);
		const [review] = events(dir, "review");
		assert.equal(review.verdict, "changes-requested");
		assert.match(review.summary, /spec ok.*risk bad/);
		const inputs = ["spec", "risk"].map((task) => fs.readFileSync(path.join(seen, task), "utf8"));
		assert.equal(inputs[0].split("\n").slice(1).join("\n"), inputs[1].split("\n").slice(1).join("\n"));
	});
}

test("one failed reviewer of two is an error, and the other's findings are printed", async () => {
	const { dir, write } = await repo(RISK);
	write("billing/charge.js", "// CHARGE_FIRST\n");
	const { bin } = pairStub({
		spec: JSON.stringify({ summary: "s", findings: [blocking("a.js", "SURVIVOR")] }),
	});
	const res = await run(dir, ["review", "--via", "codex"], { STDD_CODEX_BIN: bin });
	assert.equal(res.code, 2, res.stdout + res.stderr);
	assert.match(res.stderr, /SURVIVOR/);
	const [review] = events(dir, "review");
	assert.equal(review.verdict, "error");
	assert.match(review.reason, /risk reviewer/);
	assert.equal(review.runner.exit, 3);
});

test("one reviewer of two timing out is an error, and a retry asks for two again", async () => {
	const { dir, write } = await repo(RISK);
	write("billing/charge.js", "// CHARGE_FIRST\n");
	const bin = path.join(tmpDir(), "half-slow-stub");
	const answer = JSON.stringify({ summary: "s", findings: [blocking("a.js", "SURVIVOR")] });
	fs.writeFileSync(
		bin,
		`#!/bin/sh\nread -r first\ncat > /dev/null\ncase "$first" in *risk) exec sleep 30;; esac\nprintf '%s' '${answer}'\n`,
	);
	fs.chmodSync(bin, 0o755);
	const res = await run(dir, ["review", "--via", "claude", "--timeout", "3"], { STDD_CLAUDE_BIN: bin });
	assert.equal(res.code, 2, res.stdout + res.stderr);
	assert.match(res.stderr, /SURVIVOR/);
	const [review] = events(dir, "review");
	assert.match(review.reason, /the risk reviewer timed out after 3s/);
	assert.equal(review.findings, undefined);
	await dispatch(dir);
	assert.deepEqual(events(dir, "review-request").at(-1).reviewers, ["spec", "risk"]);
});

test("a reviewer that outlives --timeout is an error verdict", async () => {
	const { dir } = await repo();
	const bin = path.join(tmpDir(), "slow-stub");
	fs.writeFileSync(bin, "#!/bin/sh\nexec sleep 30\n");
	fs.chmodSync(bin, 0o755);
	const res = await run(dir, ["review", "--via", "codex", "--timeout", "1"], { STDD_CODEX_BIN: bin });
	assert.equal(res.code, 2, res.stdout + res.stderr);
	assert.match(events(dir, "review")[0].reason, /timed out after 1s/);
	assert.equal(events(dir, "review")[0].runner.error, "timeout");
});

// --- settling a small edit ---

const verifyAndSettle = async (dir) => {
	assert.equal((await run(dir, ["verify", "--", "true"])).code, 0);
	return run(dir, ["review", "--settle"]);
};

test("with risk paths configured, a small edit outside them settles and is named", async () => {
	const { dir, write } = await repo(RISK);
	await dispatch(dir);
	assert.equal((await grade(dir, [advisory("a.js")])).code, 0);
	write("a.js", "// A_SECOND\n");
	write("b.js", "// B_SECOND\n");
	write("d.js", "// D_NEW\n");
	const refused = await run(dir, ["review", "--via", "subagent"]);
	assert.equal(refused.code, 1);
	assert.match(refused.stderr, /stdd review --settle/);
	const settled = await verifyAndSettle(dir);
	assert.equal(settled.code, 0, settled.stderr);
	assert.match(settled.stdout, /not reviewed: b\.js, d\.js/);
	assert.deepEqual(events(dir, "review").at(-1).unreviewed, ["b.js", "d.js"]);
	assert.equal((await run(dir, ["status", "--gate"])).code, 0);
});

test("an advisory that names a risk path or a stdd file does not make it settleable", async () => {
	// the last name is displayed quoted, and no risk path is configured there
	for (const [file, shown, config] of [
		["billing/charge.js", "billing/charge.js", RISK],
		[".stdd/config.json", ".stdd/config.json", RISK],
		[".stdd/local/a\\b", '".stdd/local/a\\\\b"', undefined],
	]) {
		const { dir, write } = await repo(config);
		if (config === undefined) write(file, "// FIRST\n");
		await dispatch(dir);
		await grade(dir, [advisory(shown)]);
		write(file, `${fs.readFileSync(path.join(dir, file), "utf8")}\n`);
		const res = await verifyAndSettle(dir);
		assert.equal(res.code, 1, res.stdout);
		assert.match(res.stderr, config === undefined ? /stdd's own files changed/ : /changed/);
		assert.ok(res.stderr.includes(shown), res.stderr);
	}
});

test("dropping the risk paths from the config does not make a risk path settleable", async () => {
	const { dir, write } = await repo(RISK);
	await dispatch(dir);
	await grade(dir, [advisory(".stdd/config.json"), advisory("billing/charge.js")]);
	const config = JSON.parse(fs.readFileSync(path.join(dir, ".stdd", "config.json"), "utf8"));
	delete config.review.riskPaths;
	write(".stdd/config.json", JSON.stringify(config));
	write("billing/charge.js", "// CHARGE_LATER\n");
	const res = await verifyAndSettle(dir);
	assert.equal(res.code, 1, res.stdout);
	assert.match(res.stderr, /\.stdd\/config\.json/);
});

test("a clean approval settles a small edit only when risk paths are configured", async () => {
	for (const [config, code] of [
		[RISK, 0],
		[{}, 1],
	]) {
		const { dir, write } = await repo(config);
		await dispatch(dir);
		await grade(dir, []);
		write("b.js", "// B_SECOND\n");
		const res = await verifyAndSettle(dir);
		assert.equal(res.code, code, res.stdout + res.stderr);
		if (code === 1) assert.match(res.stderr, /b\.js.*real round/);
	}
});

test("a risk path, a canonical doc, stdd's own files, or a sixth file needs a real round", async (t) => {
	const cases = {
		"risk path": { edits: ["billing/charge.js"], names: /billing\/charge\.js/ },
		"canonical doc": { edits: ["docs/spec.md"], names: /docs\/spec\.md/ },
		"stdd config": { edits: [".stdd/config.json"], names: /\.stdd\/config\.json/, keep: true },
		"six files": {
			edits: ["b.js", "c.js", "d.js", "e.js", "f.js", "g.js"],
			names: /6 files.*at most 5/,
		},
	};
	for (const [name, { edits, names, keep }] of Object.entries(cases)) {
		await t.test(name, async () => {
			const { dir, write } = await repo(RISK);
			await dispatch(dir);
			await grade(dir, []);
			for (const file of edits) {
				write(file, keep ? `${fs.readFileSync(path.join(dir, file), "utf8")}\n` : "// EDITED\n");
			}
			const res = await verifyAndSettle(dir);
			assert.equal(res.code, 1, res.stdout);
			assert.match(res.stderr, names);
			assert.equal(events(dir, "review").length, 1, "nothing recorded");
		});
	}
});

test("settlements are measured against the reviewed approval, so they never add up", async () => {
	const { dir, write } = await repo(RISK);
	await dispatch(dir);
	await grade(dir, []);
	const [approval] = events(dir, "review");
	for (const file of ["a.js", "b.js", "c.js"]) write(file, "// EDITED\n");
	assert.equal((await verifyAndSettle(dir)).code, 0);
	write("d.js", "// EDITED\n");
	const second = await verifyAndSettle(dir);
	assert.equal(second.code, 0, second.stderr);
	const last = events(dir, "review").at(-1);
	assert.equal(last.settles, approval.request);
	assert.deepEqual(last.unreviewed, ["a.js", "b.js", "c.js", "d.js"]);
	for (const file of ["e.js", "f.js"]) write(file, "// EDITED\n");
	assert.equal((await verifyAndSettle(dir)).code, 1);

	const { brief } = await dispatch(dir);
	const diff = section(brief, "## Diff");
	for (const file of ["a", "b", "c", "d", "e", "f"]) {
		assert.match(diff, new RegExp(`${file}\\.js`), "the real round shows what settlements let through");
	}
});
