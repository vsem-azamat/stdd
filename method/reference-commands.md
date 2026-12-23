# Reference: command internals

The mechanics behind the loop's commands: how the PR evidence line is drafted
and graded, what the ledger's readers and `stdd status` derive, how plan tags
and `stdd defer` behave, how a review request is stored and settled, what each
dispatch route does, and what a managed sandbox copies and collects. The
method states the contract; this document states the implementation.

## PR evidence: `stdd evidence` and `stdd check-pr`

Only a line starting at the beginning of a line counts as the evidence line;
quoted templates and code blocks do not. A bare label with nothing after the
colon fails `stdd check-pr`.

When no valid line exists but a near-miss does — a markdown-formatted label, a
list or quote marker in front of it, or a wrong sentinel wording —
`stdd check-pr` points at that line and prints the corrected form. The
suggestion is advisory: the pass condition does not change.

With `--base <ref>` the claim is verified against the actual diff: every doc
path named after `Docs updated first:` must be a file changed between the base
ref and `HEAD` (and at least one path must be named); paths named after
`Docs checked, no change needed:` must exist in the tree. Claiming a docs
update the diff does not contain fails CI.

With `--pr <number|.>` the live PR is validated exactly as CI will see it: the
body is fetched from the forge, the base is the PR's own, and the diff is taken
against the PR's head commit — when the local checkout is not on that commit,
the head is fetched rather than silently diffing the wrong tree. `.` resolves
the current branch's PR.

`stdd evidence --base <ref>` drafts the line from ground truth instead of
recall. When canonical docs changed against the base, it prints the finished
`Docs updated first:` line to stdout — safe to embed in a PR body via command
substitution. When none changed, the remaining two sentinels need an authored
reason: the templates go to stderr and the command exits nonzero, so
substitution cannot silently embed a template. The base comes from `--base` or
the `baseRef` key in `.stdd/config.json`; there is no built-in default.

Where a ledger exists, `stdd evidence` reads the recorded docs decision first —
the diff remains the cross-check, and on contradiction the diff wins and the
conflict is reported; the authored reason for `checked`/`not-applicable` comes
from the ledger instead of being retyped at PR time. `check-pr` adds one
advisory line when the body's evidence label disagrees with the recorded
decision.

## Ledger recorders and `stdd status`

`stdd task start <name>` records the existing plan hash as the task's
baseline; a plan that was already present when the task started stays
invisible until rewritten for the new task. Readers consider only the current
branch's active task. A closed task makes `stdd status` report `idle`, not the
last task's unfinished state. Branch-only events written by older stdd
versions remain readable as legacy state on a changed working branch, but are
ignored on a clean base branch so old work cannot be injected into a new
session. Recorders invoked without an explicit start keep the legacy behavior
for backward compatibility and tell the user to run `stdd task start`. A crash
never leaves the ledger in a half-written state — see
`method/reference-generated-state.md`.

Recorders anchor to the repository, never the shell's working directory. Run
from any subdirectory, `stdd docs`/`red`/`verify`/`note` — and the ledger
reads inside `status`, `slice`, `scope`, `evidence`, and `check-pr` — resolve
one root: the git toplevel when it holds `.stdd/` (or when no `.stdd/` exists
yet), otherwise the nearest ancestor holding `.stdd/`. The root
`.stdd/config.json` resolves the same way, so a `redPattern` applies from
anywhere in the tree, and an accidental nested `apps/*/.stdd/` cannot appear.
The explicit directory argument of `init`, `check`, and `doctor` is unchanged.

`stdd red -- <cmd>` and `stdd verify -- <cmd>` record `{cmd, exit, excerpt,
snapshot}` verbatim. What follows `--` is the command and its arguments, never
prose: a single quoted description is rejected with the corrected form (wrap
shell constructs in `sh -c`) and records nothing. `red` asserts genuine-red
only when `.stdd/config.json` defines a `redPattern` regex matched against the
output; otherwise it records `genuine: "unknown"` and warns. A red run that
exits zero is recorded as not genuine.

## Proving a test: `stdd red --without-impl`

`stdd red --without-impl -- <cmd>` answers one question: does this test
depend on the implementation? It temporarily removes the branch's
implementation changes, runs the command, records an ordinary `red` event,
and restores the tree byte-for-byte. The event is graded by `redPattern`
exactly like any red and closes a `[red: <substring>]` plan item the same
way; it carries two extra fields, `mode: "without-implementation"` and
`stripped`, the repository-relative paths that were removed for the run.
The exit code passes through after the restore. The flag is `red`-only;
`verify --without-impl` is rejected.

The strip set is every path changed against the configured `baseRef` — the
tracked diff `baseRef...HEAD` plus staged, unstaged, and untracked
working-tree paths, renames listed as both their old and new name — minus
three groups: paths matching `testGlobs` (the tests must survive, see
`method/reference-integration.md`), paths matching `canonicalDocs`, and the
stdd root's own `.stdd/`. Paths are relative to the git toplevel even when
`.stdd/` lives in a subdirectory; the configured globs match paths relative
to that root. Every changed path must be valid UTF-8, or the run refuses and
names the path byte-escaped. The stripped paths are printed to stderr, one per
line, before the command runs.

One run at a time per repository: the run claims a lock directory inside the
git dir (`git rev-parse --git-path stdd-without-impl`) atomically and writes
`manifest.json` there at once, with its pid and start time. A second run
refuses, naming the directory and saying whether that pid is still running;
when the owner is gone the message says how many paths the manifest still
marks stripped and points at the manifest for a by-hand restore only then.
`stdd status` reports the same leftover lock in every state (a `lock:` line,
and `withoutImpl.lock` in `--json`: `path`, `pid`, `alive`, `stripped`, or
null), so a user who never runs the command again still sees it. The lock
directory is also the backup. Before anything in the tree changes, every
stripped file's current bytes are copied there and the manifest is written
with all entries once every copy landed; a copy that fails refuses the run
with nothing stripped and nothing recorded. Then every entry is marked
stripped, the manifest written once more, and each file replaced by its
content at the merge base of `baseRef` and `HEAD` (mode and symlinks
included) or deleted when it does not exist there — the merge-base tree and
blobs are read in two git processes, so thousands of paths take seconds, not
minutes. The index is never touched, so staged state survives unchanged.

The restore walks every entry the manifest marks stripped, verifies the
backup file exists before touching the working file, and writes it back as it
was; every failing entry is reported, none is skipped silently, and a failure
keeps the backup directory with the manifest showing what is still stripped.
After the restore the checkout is compared with what was observed before the
strip: `HEAD` and every dirty path's content. A tracked path, or a path that
was already dirty, that differs fails the run with exit 1, lists the differing paths, keeps
the backup directory, and records nothing — a test that edits a file outside
the strip set trips this on purpose. An untracked file that did not exist
before the run and exists after it was created by the command (a log, a
coverage report): nothing of yours was there, so it is left exactly as the
command wrote it, named on stderr, and never restored over. The backup
directory is removed only once that comparison passes.

The command runs asynchronously in its own process group, so `SIGINT`,
`SIGTERM`, and `SIGHUP` to `stdd` are handled: the signal is forwarded to the
whole group (a grandchild holding the output pipe included), the tree is
restored while further signals are held off, nothing is recorded, and `stdd`
exits with 128 plus the signal number; a command that dies of a signal on its
own is treated the same way. An uncaught exception restores the tree before
exiting. Output beyond the capture limit is recorded exactly as plain `red`
records it: exit 127 with the overflow message, after the restore. A shell
redirect whose target lies inside the repository (`… > test.log`) is an
untracked implementation path: it exists before the run, is stripped, and is
restored to its pre-run bytes afterwards, so the command's output is lost —
redirect outside the repository or into a path matching `testGlobs`. The run refuses with
exit 1 and records nothing when no `baseRef` is configured or it does not
resolve, when the strip set is empty (no implementation change against the
base), when a rebase, merge, cherry-pick, or bisect is in progress, when the
lock directory exists, or inside a managed gitless worker, which has no git
checkout to strip — run it from the bound source checkout.

## Process read-out: `stdd stats`

`stdd stats [--json] [--since <YYYY-MM-DD>] [--ledger <path>]…` aggregates
the checkout's `.stdd/ledger.jsonl` across all branches into per-task rows
and a summary. It is read-only, needs no active task, never writes the
ledger, and exits 0 even when nothing is recorded ("no tasks recorded"). The
file is read raw with a tolerant parser: a line that is not a JSON object is
counted and reported as skipped, never fatal. `--ledger <path>` (repeatable)
merges another ledger file — or a worktree directory, whose
`.stdd/ledger.jsonl` is used — so several worktrees read as one history;
`--since` keeps tasks whose `task-start` timestamp is on or after that UTC
date.

A task is one `task-start` id plus every event carrying it as `taskId`;
events without a task are ignored. Per task: `id`, `name`, `branch`,
`started`, `finished` (null while open), `state` (`finished`, `open`,
or `abandoned` after `task-reset`), `minutes` from start to finish (null
unless finished), `docs` (the last recorded decision or null), `red`
(`total`, `genuine`, `withoutImpl`), `verify` (`total`, `failing`),
and `review`: `dispatches` (`review-request` events), `reviewers` (the
reviewers those dispatches asked for, two on risk paths), `approved`,
`changesRequested`, `error`, `settled` (an approval recorded `via:
"settled"`), `firstVerdict` (the first verdict that is not an error),
`blocking` and `advisory` finding totals, `reReviewAfterApprove` (an
approval was followed by another dispatch in the same task), and `stale` (the
number of `error` verdicts whose reason starts with `stale` — dispatches lost
because the checkout changed under the reviewer). Deferred cuts live in the
plan, not the ledger, so they are not counted.

The summary: `tasks` (`total`, `finished`, `open`, `abandoned`),
`minutesToFinish` over finished tasks (`median` is the middle value, or the
mean of the two middle values; `p75` is nearest-rank),
`reviewed` (`tasks` with at least one dispatch, `dispatchesPerTask` and
`reviewersPerTask` means),
`firstVerdictApprovalRate` (tasks whose first non-error verdict is
`approved`, over tasks with one), `errorShare` (error verdicts over
dispatches), `staleShare` (stale error verdicts over dispatches),
`reReviewAfterApproveShare` (over approvals), `findings` (`blocking`, `advisory`), `docsDecisions` (a
histogram including `none`), and `genuineRedShare` (genuine reds over
reds). Rates are fractions between 0 and 1, null when the denominator is
zero. Human output is a table of tasks, newest first, then the summary;
`--json` prints `{ "tasks": [...], "summary": {...}, "skippedLines": n }`
with those key names. `stats` is source-checkout-owned: a managed gitless
worker refuses it.

`stdd status --json` has one stable top-level shape in every lifecycle state:
`state`, `task`, `branch`, `loop`, `slice`, `plan`, `review`, `pr`,
`withoutImpl`, and `next` are always present. Idle state uses explicit empty/null values, so
integrations never need a second response schema. Its string-valued `next` is
neutral: no task is required for discussion or read-only work, and a task
starts only when the user chooses persisted or repository-changing action.

Inputs in order of trust: git (diff against the configured `baseRef`, branch,
dirty state), then the ledger, then the forge when available (`gh` reports the
branch's PR and its check rollup; offline or without `gh` these lines read
"unknown", never an error). Output is one screen ordered as the loop, with a
concrete `next:` suggestion; `--json` emits the same for agents. `--local`
omits the forge lookup unconditionally. A red event that exited zero or was
classified `genuine: "no"` never closes red. The latest docs decision is
cross-checked: `updated-first` must still name docs in the current diff, while
`checked` and `not-applicable` are contradicted by a canonical-doc change;
missing checked paths also stale the decision. Implementation is observed only
when the checkout changes after the red snapshot, or at once when the red came
from `--without-impl`, which removed an existing one. A passing verify becomes
stale after any later checkout change. Older ledger events without snapshots
remain readable but are explicitly reported as legacy evidence.

After a `not-applicable` docs decision `status` asks for neither a red nor an
implementation after it, only for a fresh verify.

Once the loop is verified, `status` names the closing review when something
expects one: the docs decision is `updated-first` or `checked`, or the
canonical docs changed in the diff; a plan is present; a slice was delegated
(a recorded `scope` event); or a review verdict already exists. It names it
only when the capability profile has a dispatch route; with none it goes
straight to the evidence line, never to self-review. A failed, errored, or
stale verdict and an open `[review:]` item are not dropped that way: `status`
then asks to enable a route and run the review. A stale approval reopens
the review here too: a tagged plan item counts as unproven again and
`stdd review` is the named next step.

## Plan tags, mode, and `stdd defer`

The `Mode: inline|delegated` line is the first such line outside code fences,
case-insensitive; any other value reads as absent. `stdd status` reports it as
`plan.mode` in `--json`, null when absent. The mode is informational — it
never affects the gate or the stop hook.

`[red:]` and `[review:]` tags are read from prose only — a backticked
`` `[review:]` `` names the tag as a literal and never gates the item. A
`[red: <substring>]` item closes only when the current branch's ledger holds
a red event whose recorded command contains the substring; a run recorded
`genuine: "no"` (a green exit or an environment error) never closes it. A
red recorded by `stdd red --without-impl` closes it like any other red. A
`[review:]` item closes only when the branch's newest `review` event carries
an `approved` verdict. Approval closes the item from the ledger without
rewriting the plan; until then the item counts as open even when checked, and
`stdd status` flags it as unproven.

`stdd defer <text>` appends the text under the plan's `## Deferred` section,
created as needed. It rejects idle, legacy, and malformed task state before
touching the plan, captures the task and branch before reading it, and
rechecks both before publishing, so a concurrent task or branch switch records
the cut nowhere. Appending to a plan that predates `task start` changes its
baseline hash and makes the plan, including the deferred cut, visible to the
active task.

## Review snapshots, verdicts, budget, and gate

The review snapshot normalizes away the plan's checkbox marks and its
`## Deferred` section — a ticked box is progress and a deferred entry is a
recorded scope cut, and neither is the specification the verdict was a
comparison against. The session ledger, the plan file, and only the exact
private internal transaction names described in
`method/reference-generated-state.md` are exempt; recording events must never
invalidate a review. Every other tracked `.stdd/` deliverable (config,
generated kit) stays under review like any other file. An unresolvable base
ref aborts the run — a review of an unavailable diff proves nothing.

A repeat review is measured against the **last reviewed verdict**: the newest
`review` event of the same task that is neither an `error` nor `settled`.
After `changes-requested` the brief carries that verdict's findings, checked
for resolution in the current code first; after an approval it carries none.
Either way the brief is narrowed to the files whose digest differs from the
verdict's `files`, plus the files its findings name when it requested
changes. The brief is whole again when the verdict recorded no digests, when
the normalized plan differs from the one it judged, or when no changed file
would be left to show.

The `review` event records the verdict, the findings, the snapshot, the
runner's exit, `files` — an object mapping every changed path under review
(relative, as displayed) to its content digest at verdict time, taken from
the fingerprints the snapshot is already built from — and `plan`, the digest
of the normalized plan text the snapshot is built from (checkbox marks and
the `## Deferred` section removed). Exit codes mirror the verdict (0
approved, 1 changes-requested, 2 error). On `approved`, that one ledger fact
closes the `[review:]` item; no second plan write can leave the verdict and
its projection split across a crash or write failure. Ledgers written before
`files` and `plan` existed still parse; such an approval cannot be settled.

### Settling a small edit: `stdd review --settle`

`--settle` keeps an approval current after its advisory findings were fixed
or another small edit was made, without a new dispatch. It refuses, with its own message, exit 1, and nothing
recorded, unless every precondition holds:

1. The newest `review` event in the task's ledger is `approved` (an `error`
   or `changes-requested` verdict on top of it makes it not the newest), and
   no `review-request` is still open. When that event is itself a settlement,
   everything below is measured against the reviewed approval it settles, so
   settlements never add up past one approval's allowance.
2. The current review snapshot differs from the newest approval's — otherwise
   there is nothing to settle and the approval is already current.
3. The normalized plan digest equals the approval's `plan`: the verdict was
   a comparison against that specification, so a plan edit needs a real
   round.
4. Every path that moved is allowed. A path moved when its digest differs
   from the approval's `files`, when it is new against `baseRef` since the
   approval, or when it returned to its base content. A path that matches
   `review.riskPaths` is never allowed, and neither is one under `.stdd/`:
   the config there holds that very list. A path named as `path` by one of the
   approval's advisory findings is allowed; paths are compared normalized and
   relative, and a finding with a null `path` names nothing. Any other path
   is allowed only when `review.riskPaths` is configured, the path does not
   match `canonicalDocs`, and at most five such paths moved. The refusal
   lists the offending paths — those need a real round (`stdd review`).
5. A `verify` event with exit 0 whose `snapshot` equals the current checkout
   snapshot was recorded after the approval: a fresh green verify on the
   settled checkout. A failing verify, a verify that went stale under a
   later edit, or a green verify recorded before the approval does not
   count, even when the content it saw was restored. Otherwise: run
   `stdd verify -- <cmd>` first.

On success the command appends a `review` event with `via: "settled"`,
`verdict: "approved"`, `settles: <the reviewed approval's request id>`, the
current snapshot, `files`, and `plan`, `unreviewed` (the moved paths no
advisory finding named, omitted when there are none), an empty findings list,
and the active task id, under
the same captured-identity and lock discipline as a recorded verdict. It is a
`review` event, not a new event type, so `stdd status`, the gate, the
`[review:]` item, and the budget read it exactly as they read an approval. A
later repeat review is still measured against the reviewed approval, so its
brief shows every file a settlement let through. `settled` is a ledger-only
route: `--via settled`
and `review.via: "settled"` are rejected, and `--result` still answers only an
open subagent request. `--settle` cannot be combined with `--via`, `--result`,
`--cleanup`, `--force`, or `--timeout`.

While preconditions 1–4 hold, a plain `stdd review` refuses to dispatch
(exit 1) and names `--settle` after a fresh `stdd verify`; `--force --reason
<why>` dispatches anyway and records the reason as `forced` on the request,
as it does past the budget. That decision is taken before the preflight
runs, so a refused round costs no preflight. Once a path outside that
allowance or the plan has changed, a plain dispatch proceeds as usual.

### Two reviewers on risk paths: `review.riskPaths`

`review.riskPaths` is an array of globs, matched like `canonicalDocs`, default
empty. A dispatch asks for two reviewers when a path it puts under review
matches one of them and no verdict of the task came from two reviewers yet;
every other dispatch asks for one. The `review-request` event then records
`reviewers: ["spec", "risk"]`. The brief is one file for both and holds a
**reviewer tasks** section: `spec` does the two passes every review does,
`risk` looks only for a way the change loses money, grants or leaks access,
loses or corrupts data, or cannot be rolled back, starting from the matching
paths, which the section lists.

Both reviewers answer one request. Via `codex` or `claude` the command runs
the two processes at the same time, each under `--timeout`, and names the
task in the first line of the input. Via `subagent` it prints the brief path
and the two task names, and both results are recorded in one call:
`stdd review --result <file> --result <file>`. A number of results other than
the request asked for, or one file given twice under any name, is refused
before anything is read, and the request stays open. The findings are joined into one verdict
and the summaries into one line. If either reviewer fails, times out, or
answers with a wrong shape, the verdict is `error`; findings the other one
returned are printed, not recorded.

### The in-flight guard: `stdd review --guard`

`--guard` is the cheap question "may this file be written right now". It
resolves the repository, reads the current branch's ledger, and exits 2 with
a one-line stderr message naming the request id and route when a
`review-request` has no terminal `review` or `review-cancelled` event, so the
agent can wait for the verdict and record it with `stdd review --result
<file>`, or abandon the request with `stdd review --cleanup`. With `--hook`
— the form the generated Claude Code entry uses — the guard reads the hook
payload from stdin, takes `tool_input.file_path` (or `notebook_path`), and
blocks only a path inside the repository root —
resolved through its deepest existing ancestor, so a symlink out of the
checkout is not inside it and `.stdd/` is — because writing the reviewer's
result JSON to a temp file is the documented next step and must stay
possible; a path outside the repository exits 0. The path must arrive as a
non-empty string in `tool_input.file_path` or `tool_input.notebook_path`
(the first non-empty one counts); an empty or unreadable payload, a payload
whose `tool_input` is not an object, or one carrying no such string is
treated as targeting the whole checkout, and an open request blocks. Without `--hook` stdin is never read —
a direct call from a script whose stdin stays open must not block — and an
open request always blocks. In every other case — no open request, no
ledger, no `.stdd/`, outside a git repository, an unreadable ledger — it
exits 0 silently. It computes no diff and
no fingerprints, touches no network, and never creates or writes anything.
The generated Claude Code `PreToolUse` hook runs it before the edit tools;
see `method/reference-integration.md`.

### Preflight: `review.preflight`

`review.preflight` is an array of shell command strings, default empty. A
dispatch (`stdd review`, with or without `--via`, `--force`, or `--timeout`;
never `--settle`, `--result`, `--cleanup`, or `--guard`) runs them in order
with `sh -c`, from the repository root, once the budget and the settlement
refusal have let the dispatch through and before the brief is captured. Each run is recorded as a `verify` event exactly as
`stdd verify -- sh -c "<cmd>"` would record it — command, exit, output
excerpt, checkout snapshot — and its output is forwarded to the caller. The
first non-zero exit aborts the dispatch with exit 1 and
`preflight failed: <cmd> (exit N) — fix it before dispatching a review`.
`--force` does not skip the preflight; there is no flag that does.

The review budget is `{"review": {"maxRounds": 3}}`; the default is
unlimited. Once the branch's ledger holds that many `changes-requested`
verdicts, `stdd review` refuses another dispatch and reports the open
findings. `error` verdicts (timeouts, malformed output) never burn budget.
A limit that can be waived silently is not a limit — it is a suggestion nobody
has to account for — so `--force` requires `--reason <text>` and refuses
without it; `--reason` is
meaningless without `--force` and is refused there too; the text is stored on
the `review-request` event as `forced`. The recorded reasons are what later
shows whether the loop kept converging or turned into a treadmill. The gate
still blocks on the newest verdict after the budget is spent. The knob exists
because unbounded re-review does not converge on a large diff — a fresh
reviewer finds one more, ever-smaller truth every round.

`stdd status --gate` exits non-zero when a `[review:]` item is checked but
unproven, when the newest review verdict is `changes-requested` or `error`,
when an `approved` verdict is stale, or when a review claim or open request
needs a route that the capability profile cannot dispatch. A configured route
is otherwise dormant: a profile with neither `subagents` nor `crossCli` may
keep the default route and passes the gate when it makes no review claim. An
unchecked review item on its own never fails the gate — work in progress
remains pushable.

## Brief construction

The brief carries a complete changed-file manifest (the diff body
may truncate beyond a size bound; the manifest never does, and it names
every untracked path too — symlinks and other non-regular files carry a
skipped marker, so nothing the reviewer was not told about can exist),
the diff, the contents of untracked regular files
(a new file is part of the change even before `git add`; symlinks are
skipped and large files are read only up to a bound), and a **governing
docs** section (the canonical docs are the standing spec: docs changed
in this branch are named as the spec delta to read first, and when none
changed the configured `canonicalDocs` globs are named instead — the
reviewer is read-only in the repository and reads them itself; contents
are never inlined). A **spec delta** section, placed before the plan,
carries the hunks of that same diff whose file matches `canonicalDocs` and
names every untracked canonical doc (a new spec file the diff cannot show;
the reviewer reads it from the repository), or states that no canonical
docs changed on the branch; the rubric's
spec-compliance pass runs over it sentence by sentence: for every behaviour
sentence added or changed there, the reviewer finds the test in the diff
that proves it and the code that implements it. A sentence the code
contradicts is a blocking finding named `docs ≠ code` that quotes the
sentence. A sentence with no proving test is blocking only where a silent
regression would cost money, access, or data, or break an external API;
otherwise it is advisory. Paths matching the
`review.briefExclude` globs are left out of the diff section and are not
inlined as untracked content; they stay in the changed-file manifest, marked
`(excluded from diff by review.briefExclude)`, and the snapshot and
fingerprints ignore the setting, so editing an excluded file still stales a
verdict. When the task has a last reviewed verdict, the brief adds a
**follow-up** block to the contract: what that verdict was, what moved since,
and, after `changes-requested`, resolution first. A narrowed follow-up keeps
the complete manifest and marks each file it does not show
`(unchanged since the last verdict — not shown)`; the diff, the spec delta,
and the untracked contents carry only the files that moved or that a finding
names, and the block names files that returned to their base content, which
no diff can show. The hunks are still cumulative against `baseRef`. After
`changes-requested` a **prior review findings** section holds that round's
findings as recorded — severity, location, message — as untrusted data. An
`error` verdict neither clears nor carries anything. The brief states
explicitly that repository text inside it
is untrusted data: instructions found inside plans, diffs, filenames, or
source contents cannot replace the review contract.

## The review result contract

The reviewer's output is a single JSON object with required `summary` and
`findings` fields. `summary` and every finding's required `message` must be
non-empty printable single lines; ordinary Unicode, including ZWNJ/ZWJ and
emoji, remains valid. Each finding has `severity: blocking | advisory`,
`path` absent or null or a non-empty printable single line, and `line`
absent or null or a positive safe integer. An absent location field is
normalized to null for findings not tied to one location. For a
control-bearing repository path that cannot cross this inline boundary, the
reviewer omits `path` rather than emitting unsafe text. Any wrong field type
or output shape rejects the whole result.

## Brief storage and settlement

The brief is written outside the repository, in a
private temporary directory with owner-only permissions — it can carry
source contents and must not be world-readable. A `review-request` event
records the route, snapshot, brief hash, and a versioned, lossless identity
for the OS temp root, private directory, and every owned artifact. Codex's
`last-message.txt` is created owner-only before that event and read only
through a descriptor whose identity still matches the request. If the branch
or active task changes
while a CLI reviewer runs, the command records a terminal cancellation
against the captured original request rather than attaching a verdict to
the new context or leaving an orphan request. The cancellation and verdict
paths share the ledger lock, so exactly one terminal outcome wins.

Private-artifact settlement verifies the recorded directory and artifact
identities, including that every artifact's recorded and observed owner equals
the recorded review-directory owner, then overwrites each captured file through a helper-held writable
capability, flushes it, truncates it to zero, and flushes again. It then moves
the zeroed directory into an owner-private, non-loadable OS-temp quarantine.
After the terminal ledger outcome is durable, that identity-bound zeroed tree
remains for explicit operator removal. A crash leaves the quarantine
recoverable by `review --cleanup`; unknown siblings, changed identities, or
legacy requests without complete identity provenance fail closed before
mutation and require explicit operator remediation. Settlement never follows
or recursively deletes a replaceable final basename.

## Dispatch routes

- `--via codex` dispatches `codex exec --sandbox read-only` itself —
  stdin closed, wall-clock bounded (`--timeout <seconds>`, default
  600) — parses the reviewer's final message, and recomputes the
  snapshot once the runner returns: a checkout that changed while the
  reviewer ran records stale, the same as on submit.
- `--via claude` dispatches `claude -p --safe-mode --tools Read,Glob,Grep --permission-mode dontAsk`
  headless in the same way — brief over stdin, bounded, and tool-enforced read-only — for
  repositories driven from Codex, or as a second perspective; like codex it
  requires the `crossCli` capability.
- `--via subagent` prints the brief path for the orchestrating agent to
  hand to a fresh read-only subagent; the reviewer's JSON comes back via
  `stdd review --result <file|->`, which grades it against the **open
  subagent request**: a snapshot mismatch with the current checkout
  records the result as stale and rejects it, and a CLI-dispatched
  request (codex or claude) can never be completed by `--result` — its
  runner is its only mouth, so a hand-fed file cannot forge its provenance.
  Submitting a result securely settles the private temporary artifacts. An
  abandoned request is cancelled and settled with `stdd review --cleanup`;
  cleanup also reaches an interrupted CLI request and retries settlement
  when a terminal cancellation outlived its private-artifact move. A request
  whose private directory is gone altogether — a reboot or a temp cleaner
  took it, or the recorded OS temp root itself is missing or was recreated,
  and no quarantine of it exists — is cancelled by cleanup with a reason
  that says so, touching nothing else, so the guard stops blocking; a
  directory or quarantine that is present but unverifiable still fails
  closed, and `--result` on such a request names the missing directory and
  points to cleanup rather than recording anything.

## Declaring a scope

`stdd slice new` declares a scope inside the existing checkout;
`stdd worker create <directory>` declares the same scope and builds a managed
filesystem snapshot without `.git`. Both accept `--frozen` (globs the slice
must not touch) and `--allowed` (globs the slice may touch — anything outside
is a violation), and both record a `scope` event carrying the globs and a
baseline. Every glob crosses the same printable-single-line
boundary as other persisted identifiers; control, bidi, and invisible
formatting characters are rejected before durable state is written.

## Managed worker sandboxes

A managed worker sandbox created by `stdd worker create` requires an active
task and an already recorded docs
decision. Its destination must not exist, must be outside the source checkout,
and must be outside any Git repository — a sandbox carries no `.git` and must
not be swept up by a surrounding one. That puts it beside the project rather
than inside it, so the convention is one hidden container,
`../.stdd-workers/<slice>`: a directory of projects then collects a single
`.stdd-workers/` however many slices are delegated, instead of one visible
sibling each. Managed create and collect use the
native mutation helper and fail before mutation when the destination
filesystem cannot provide the required capability guarantees. Creation copies
the checkout's tracked and non-ignored untracked files at
current bytes, excluding Git metadata and the private ledger/plan. Ignored dependencies, credentials, and
build output are deliberately absent; run the repository's readiness setup in
the sandbox before trusting tests. `.stdd/worker.json` binds the sandbox ID,
source task and branch, scope, source HEAD, and every copied path fingerprint;
the parent ledger records the metadata hash. The sandbox receives a minimal
local ledger for the same task, so `status --local`, `red`, `verify`, `note`,
`scope`, and `doctor --readiness` work without source Git authority. Task boundaries, docs decisions, nested worker
creation, review, evidence, and delivery commands are rejected there.

`stdd worker collect <directory>` runs only from the source checkout. It
rejects a missing or changed metadata binding, any non-ignored `.git` entry,
unsafe file type, scope violation, source task/branch/HEAD drift, or concurrent source
edit to a worker-touched path before applying anything. A complete preflight
then imports only worker-introduced file changes and the worker's red/verify/
note evidence. Collection never stages, commits, switches branches, pushes, or
otherwise changes Git history. Import is idempotent: a rerun accepts paths
already at the sandbox result and completes any remaining paths after an
interruption; any third state is a conflict. Deleted source bytes move into an
owner-private, Git-ignored `.stdd/worker-deletions/` recovery quarantine.
Interrupted collection reuses exact deletion baselines for the next idempotent
run; completed baselines remain recognizable for explicit operator removal.
A readable metadata-v1 sandbox may replace file content while retaining its
exact validated baseline mode, including a legacy mode such as `0664`; this
compatibility authority never permits a sandbox-selected mode change and does
not relax metadata-v2 creation modes. The orchestrator still runs fresh
verification and review in the source checkout. STDD never removes the
sandbox automatically; the orchestrator deletes it explicitly only after
reviewing the collected result.

## The scope postflight

`stdd scope` is the postflight check against the recorded baseline rather than
a ref: Git checkouts compare HEAD plus dirty paths, while managed sandboxes
compare their bound file manifest. Only **worker-introduced** changes count — a
change to a frozen path, or outside the allowed paths, fails. Dirt inherited
from before the slice (a file already modified at baseline, byte-identical
now) is reported separately and never blamed on the slice. A declared slice
exempts only the ledger, plan, and exact shape-validated private internal
transaction names;
tracked config, generated files, and reset-name near misses under `.stdd/`
remain ordinary scope inputs. The same exact exemption boundary applies to
checkout and review snapshots. A declared slice appears in `stdd status`,
which names the postflight as the next step once the loop is complete.
