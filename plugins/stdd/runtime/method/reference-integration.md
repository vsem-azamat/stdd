# Reference: installation, agent hosts, and automation

What `stdd init` and `stdd configure` write, what each agent host receives,
and how the optional CI and lifecycle-hook adapters behave. The method states
that these surfaces exist; this document states what they do.

## Repository configuration

`.stdd/config.json` carries the declarations the method names; this is their
syntax.

**Readiness.** `readiness.required` lists paths that must exist before
verification output can be trusted, each with a repo-authored fix hint.
`stdd doctor` reports missing ones; `stdd doctor --readiness` runs only that
section. The check is purely declarative — stdd verifies and prescribes, it
never installs, and it does not detect a stale-but-present artifact (freshness
belongs to the repo's own build tooling).

**Content rules.** Each `contentRules` entry names the rule, a `files` glob, a
`forbid` and/or `require` regex, an optional repo-authored `message`, and
`newFilesOnly: true` to grade only files added against `baseRef` (without a
resolvable base, all matches are graded). `stdd check` reports hits as
violations; `stdd doctor` reports the section's health. The kit ships the
mechanism — the adopting repo authors the rule.

**Test globs.** `testGlobs` names the paths `stdd red --without-impl`
keeps in place while it strips the branch's implementation: the tests being
proven and their fixtures. Default: `**/*.test.*`, `**/*.spec.*`,
`**/__tests__/**`, `**/test/**`, `**/tests/**`, `**/e2e/**`, and
`**/fixtures/**`. Replace the list when the repository keeps tests
elsewhere; a test file that matches no glob is stripped with the
implementation and the run proves nothing. The same tiny glob dialect as
`canonicalDocs` applies (`*` within a segment, `**` across segments).

**Branch pattern.** With a `branchPattern` regex, `stdd check` run on a branch
also validates the branch name — the pre-push hook thus rejects a doomed name
before the forge does. A detached checkout (CI) skips the rule, and the pattern
must match every branch a human pushes, including long-lived ones
(`^(main|dev|feat/|fix/)…`).

**Artifact policy.** `forbiddenArtifacts` globs name committed working
artifacts `stdd check` rejects; narrow them deliberately for any
repository-specific archive paths and enforce the chosen boundary with
`contentRules`, never weakening it accidentally. With `projectLog.enabled` set
to `false`, `stdd check` rejects tracked `docs/project/**` files, the generated
agent instructions forbid creating or searching a project log and direct
history and rationale to git and PRs, and the installed `.stdd/method.md`
begins with the same repository-policy preamble so generic method text cannot
silently outrank the stricter rule.

**Capability profile.** `capabilities` is an object of booleans: `subagents`
(fresh subagent sessions can be dispatched), `crossCli` (selected agent CLIs
may invoke a second reviewer CLI), `worktrees` (isolated git worktrees are
available). Defaults: `subagents` and `worktrees` on, `crossCli` off.
Playbooks are compiled against the profile at `stdd init` time: a
`<!-- cap:NAME --> … <!-- /cap -->` block survives compilation only when its
capability is on (a block naming alternatives, `cap:a|b`, survives when any of
them is on), and a playbook whose frontmatter declares `requires: NAME` is
skipped entirely when it is off. Edit the profile and re-run `stdd init` — the
generated skills and the agent snippets match the project again, and generated
files a previous init wrote that fall outside the new profile are removed
(only when still byte-identical to what init wrote).

**Review routing.** `review.via` names the default closing-review route
(`subagent`, `codex`, or `claude`; `settled` is a ledger-only value and is
rejected here) and `review.maxRounds` the round budget (`0` is unlimited).
`review.preflight` is an array of shell command strings, each a non-empty
printable single line, that `stdd review` runs with `sh -c` from the
repository root and records as `verify` evidence before dispatching; the
first failure aborts the dispatch. `review.briefExclude` is an array of
globs, matched like `canonicalDocs`, whose hunks and untracked contents are
kept out of the review brief while the paths stay in its manifest and in the
snapshot. `review.riskPaths` is an array of globs, matched the same way, for
the paths where a defect costs money, access, or data: a change that touches
one is reviewed by two reviewers at once, and an edit to one after an
approval always needs a real round. All three default to empty; without
`riskPaths` only advisory-named paths can be settled. `review.guardHook` is a boolean, default
`false`: when true, `stdd init --session-hook` also wires the Claude Code
`PreToolUse` edit guard described under lifecycle hooks; when false, a
managed guard entry found in `.claude/settings.json` is removed on the next
init. `stdd configure --guard-hook on|off` sets the key and re-wires the
entry in one step; editing the key and re-running `stdd init --session-hook`
is the equivalent two-step toggle. `stdd review --guard` itself works
regardless of the key, and `stdd doctor` reports whether the hook is wired
and whether that matches the key. The mechanics are in
`method/reference-commands.md`.

## Choosing the profile: `init` and `configure`

`stdd init
--capabilities <list>` writes the profile without hand-editing JSON
(named capabilities on, the rest off), and `stdd init --interview` asks
one question at a time — recommended answer first — then runs the same
init. The interview also picks the reviewer route (`review.via`) and,
for the selected native agents (Claude Code, Codex, and Pi), offers the
lifecycle integration.
When `crossCli` is selected, the first selected native host is the driver for
the repository-level reviewer default and its opposite CLI is recorded:
Claude → codex, Codex → claude, Pi → claude. Per-host generated skills use the
same opposite-host rule explicitly, so a repository compiling multiple hosts
never teaches Claude Code or Codex to review itself; Pi is a driver host, not a
`stdd review --via` runner. With no dispatch capability, generated skills omit
the `[review:]` claim and review commands entirely; manual self-review is never
presented as an independent-review fallback.

`stdd configure` re-runs the interview over an existing install, with
the **current** values as the defaults. It edits only the capability
profile and the review route — every other config key is preserved —
and recompiles the same generated targets the last init produced (the
manifest remembers them). It does not install or remove CI workflows,
change CI target selection, or remove lifecycle hooks. Stop hooks are the
explicit exception: a remembered Stop-hook target is maintained (and restored
if missing), while `--stop-hook` opts in and may install it for the selected
agents. Configure never adds pre-push or session hooks. Flag forms skip the
questions: `--capabilities <list>`,
`--review-via subagent|codex|claude`, `--max-rounds <n>` (the review
budget; 0 = unlimited), `--stop-hook`. When the profile has a dispatch
capability, an incompatible route (codex or claude without `crossCli`,
subagent without `subagents`) is an error, never a silent downgrade to
self-review. A profile with no dispatch capability may retain a dormant
route because it emits no review claim; invoking or claiming review still
requires an available route.

## Agent host outputs

For Codex (`--tools codex`), init compiles every active playbook to
`.agents/skills/<name>/SKILL.md`, where Codex can select it implicitly from
its description or the user can invoke it explicitly as `$<name>`. Init also
maintains the repo's `AGENTS.md`: the short STDD section is written between
`stdd:begin`/`stdd:end` marker comments. The file is created when absent, the
marked section is replaced in place when present, and content outside the
markers is never touched. The section is also saved to
`.stdd/AGENTS-snippet.md` for manual composition.

For Claude Code (`--tools claude`), the same playbooks compile to
`.claude/skills/<name>/SKILL.md`, invocable as `/<name>` or selected
implicitly. Init maintains the same short invariant block in `CLAUDE.md`,
between the same managed markers, and saves it as
`.stdd/CLAUDE-snippet.md`. `AGENTS.md` and `CLAUDE.md` stay user-owned and
are never manifest-tracked; the generated snippets and native skills are
manifest-tracked. The full method is never injected into every prompt:
always-on files point to `.stdd/method.md`, while skills load their detailed
workflow only when used.

A repository that keeps one instruction file for Claude Code and Codex opts in
with `stdd init --tools claude,codex --claude-instructions agents-md`. Claude
Code reads `AGENTS.md` natively only when no `CLAUDE.md`, `.claude/CLAUDE.md`
or `CLAUDE.local.md` exists in the working directory or any directory above it
(Claude Code 2.1.277+; with Bedrock or telemetry disabled, 2.1.281+). When one
exists, Claude Code loads only those files, unless one imports `@AGENTS.md`.
Source: https://code.claude.com/docs/en/memory ("AGENTS.md"). In this mode:

- Claude's managed section lives in `AGENTS.md`; init never creates
  `CLAUDE.md` and does not generate `.stdd/CLAUDE-snippet.md`.
- With `codex` selected, the one section names both forms of each routing
  skill (`$stdd-start-change` and `/stdd-start-change`).
  `.stdd/AGENTS-snippet.md` holds the section that was written; with only
  `claude` selected it carries Claude's form alone.
- Each of `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` that exists
  must import `@AGENTS.md`, otherwise Claude Code would never load the
  section. Init refuses before writing anything and asks for the import or
  for the file's removal; `stdd doctor` fails likewise. `CLAUDE.md` also loses
  every managed section, and is retired when nothing else remains.
- The import rule follows Claude Code's parsing: fenced code blocks, inline
  code spans and HTML comments are ignored, and `@AGENTS.md` or
  `@./AGENTS.md` counts anywhere on a line when bounded by whitespace or
  punctuation (`@AGENTS.md.bak` and `foo@AGENTS.md` do not count).
- `CLAUDE.md` files in directories above the repository are outside it and are
  not scanned. One there still hides `AGENTS.md`; that is a known limit.
- A `CLAUDE.md` symlinked to `AGENTS.md` is refused by init's symlink safety;
  use an `@AGENTS.md` import line instead.
- `stdd doctor` passes without `CLAUDE.md` when `AGENTS.md` carries the
  section in every selected host's form, and fails when a `CLAUDE.md` file
  lacks the import or still carries a managed section.
- The choice is remembered in `.stdd/manifest.json` `targets` as
  `claudeInstructions: "agents-md"`; a later `init` or `configure` without the
  flag keeps it. An absent field means `claude-md`, the default, where the
  section lives in `CLAUDE.md`. `--claude-instructions claude-md` restores
  that layout. The flag is an error without `claude` in `--tools`, and
  deselecting `claude` later forgets the choice: selecting it again returns to
  `claude-md`.
- A CLI older than this feature rejects a manifest carrying the field. Pin
  the project's CLI to a release that supports it before switching.

Init also installs the method's reference documents beside it, as
`.stdd/reference/<name>.md` — one per `method/reference-<name>.md` in the
package — so every path the installed method, playbooks, and skills name
resolves inside the adopting checkout with no package lookup. The canonical
sources keep their repository-relative `method/reference-*.md` names; the
rewrite to the installed path happens once, when init renders the method,
the playbooks, the native skills, and the reference copies themselves, and
when the plugin build renders its bundled skills. The copies are
manifest-tracked like the method: `stdd check` and `stdd doctor` report a
hand edit or a stale copy, a re-run of `stdd init` or `stdd configure`
rewrites them, and a copy absent from the installing kit is retired with the
other generated outputs. The plugin's bundled `runtime/method/` keeps the
package's own copies for the plugin's CLI.

For Pi (`--tools pi`), init uses the Agent Skills standard registry at
`.agents/skills/<name>/SKILL.md`, which Pi discovers natively and invokes as
`/skill:<name>`. That output is byte-identical to Codex's skill files, so a
repository selecting both hosts has one shared generated copy rather than
duplicate skill names. Pi's short router lives in `.pi/APPEND_SYSTEM.md`, not
`AGENTS.md`: this keeps Pi's `/skill:` syntax from overwriting Codex's `$`
syntax when both hosts are selected. The append-system file is user-owned;
init maintains only its marked STDD section and saves the generated source as
`.stdd/PI-snippet.md`.

Every host's managed instructions expose five mandatory routes in native
syntax: Investigation and Brainstorming are direct read-only routes, Start
Change is the explicit boundary for persisted or repository-changing action,
and Implement and Finish Change execute and close that action. The router may
sequence Investigation → Brainstorming only when unknown current facts
materially affect future design. It never sends read-only work through Start
Change or treats ordinary code and docs reading during Brainstorming as a
separate Investigation.

## Adoption modes and the universal bundle

STDD has three cumulative adoption modes. **Personal plugin** use installs the
universal STDD bundle once through Codex, Claude Code, or Pi and changes no
repository; its lazy skills remain available, while lifecycle integrations stay
dormant outside a checkout containing `.stdd/`.
**Shared repository contract** use runs `init` once and commits `.stdd/`, native
agent routing, and repository policy. **Enforced contract** use explicitly adds
repository-owned hooks, or the two CI commands below to a job the repository
owns; `init` never creates CI, and CI reads checkout and review-request facts
rather than the private ledger or agent state.

Repo-local generated skills remain a valid team contract and need no plugin.
The optional universal bundle at `plugins/stdd/` distributes one generated set
of conservative-profile skills and one CLI runtime through native Codex and
Claude Code plugin manifests or the `@stdd/plugin` Pi package. The runtime is
generated from the same source and version as `@stdd/cli`; the adopting
repository does not install that CLI package.

The adoption modes are cumulative, and for Pi they overlap by name. Codex and
Claude Code namespace a plugin's skills under the plugin, but Pi registers the
bundle's skills into the same flat `.agents/skills` registry an initialized
repository generates into, so every skill name exists twice. The repository's
definition wins: it is generated for that checkout's selected hosts, while the
bundle ships the conservative profile that assumes none of them. The bundle
still supplies its lifecycle extension and runtime. Pi reports the overlap on
interactive startup only, so a contract that watched a non-interactive run for
that report would be watching a stream the host never writes to. The bundle never owns repository
state: its lifecycle integration acts only when the checkout contains
`.stdd/`; init, task state, policy, and optional CI stay with the repository.

A host installs a plugin from a marketplace catalog, not from a bundle
directory, so this repository root carries one catalog per host — Codex reads
`.agents/plugins/marketplace.json` and Claude Code reads
`.claude-plugin/marketplace.json`. Both list the single plugin `stdd`, sourced
from the `plugins/stdd/` directory of the same checkout. Neither catalog names
a version: `npm run build:plugin` aligns the bundle manifests and nothing above
them, so a version restated in a catalog would be a second place to bump that
no build touches. Each host resolves the installed version from the bundle
manifest its entry sources.

Codex and Claude Code use the bundle's fail-open SessionStart and Stop command
hooks. If the bundled runtime cannot read an adopting checkout, SessionStart
reports fixed update-or-reinitialize guidance and exits successfully; Stop
returns the host's allow response without forwarding runtime output. Pi loads
the same skills plus a package extension. On `session_start` and
`session_compact`, that extension queues successful local status output for
the next model turn; on `agent_settled`, it queues at most one corrective
follow-up when the gate blocks. Runtime errors remain fail-open and are never
sent into a model turn. The installed bundle version governs all three hosts'
lifecycle commands.

Repository-generated pre-push/session/stop hooks are a separate integration and continue to require the exact project-local package
for pinned offline execution. The source-checkout command
`npm run build:plugin` validates every host manifest and publishes the shared
skills, Pi extension, runtime, and all six native mutation helpers through the
same capability boundary as the CLI. Retired stale skills move to an
identity-bound, non-loadable quarantine that remains available for explicit
operator removal; subsequent builds keep recognized quarantines stable.

## Project-local recipes

Project-specific recipes live in `.stdd/playbooks/local/` — markdown
playbooks with the same frontmatter contract (`name`, `description`,
`when`, optional `requires`), owned by the repository and never
overwritten by `stdd init`. They compile through the same pipeline as
the kit's playbooks — capability blocks included — into each selected host's
native skill registry. Always-on AGENTS/CLAUDE blocks remain a fixed, minimal
router: they name the method, the project-local runner, and `.stdd/policy.md`,
and do not enumerate either kit or project skills. A local recipe that
reuses a kit playbook's `name` replaces it: project knowledge outranks the kit.
Local recipe names must otherwise be unique; init rejects duplicates before
writing generated state and names both conflicting source files.
The five skills named by that router (`stdd-investigation`,
`stdd-brainstorming`, `stdd-start-change`, `stdd-implement`, and
`stdd-finish-change`) are mandatory; init rejects a profile or local override
that would make one inactive. Other inactive local overrides still shadow
their kit playbook intentionally.

## CI

CI is read-only enforcement of checkout and PR facts, composed into whatever
job the repository already runs. stdd writes no provider configuration: a
workflow is ordinary infrastructure the team owns, and generating one taught
nothing the two commands below do not already say. CI never attempts to prove
the agent's reasoning, consume the ignored ledger, dispatch workers, or mutate
Git — it grades only facts derivable from the checkout and the review request.

The contract is two commands:

```
stdd check .
<live review description> | stdd check-pr - --base <base ref>
```

Three things a hand-written job has to get right, because they are the part
that is not obvious:

- **Fetch the description live from the provider API.** An event payload is
  frozen at trigger time, so a body-only edit is never re-checked and a re-run
  replays the stale text. On GitHub that means the workflow must not read
  `github.event.pull_request.body`, and must re-run on the `edited` trigger;
  `stdd doctor` reports a workflow that validates the frozen payload — a local
  diagnostic, not part of the `stdd check` gate the job itself runs.
- **Set `pipefail` on the fetch step.** Otherwise a failed fetch feeds
  `check-pr` an empty body, which misreports as a missing evidence line
  instead of as a fetch error.
- **Check out full history.** `check-pr --base` diffs against the base ref.

`stdd doctor` flags the frozen-payload form, and flags a PR template carrying
an unquoted evidence label at the start of a line, since its placeholder
residue would pass the gate on every PR.

## Local hooks

Locally, `stdd init --hooks` writes a pre-push hook that runs exactly one
fast, offline command: `stdd check`. Nothing network-bound belongs in a
hook — a flaky gate's false positives train `--no-verify`. The hook file
is user-owned after generation (like `config.json`, it is not
manifest-tracked and never overwritten), so teams append their own steps.
stdd never touches `.git/`: install it via
`git config core.hooksPath .stdd/hooks`, or call `stdd check` from an
existing hook manager. `stdd doctor` reports whether the hook is wired
up — informationally, never as a failure.

Generated hooks invoke the project-local package offline and name the scoped
package explicitly:
`npm exec --offline --package=@stdd/cli@<generated-version> -- stdd`. They
never ask npm to resolve the unrelated unscoped package `stdd`. Install
`@stdd/cli` as an exact development dependency before wiring hooks. The
`@stdd/cli` source repository is the one dogfood exception: its generated
automation invokes `node "$(git rev-parse --show-toplevel)/cli/stdd.mjs"`
directly, because the checkout being tested is the package source and may not
exist in npm's offline cache yet.

For selected native agents, `stdd init --session-hook` wires the session-start
ritual mechanically. Claude Code and Codex each get one `SessionStart` hook
(`startup|resume|clear|compact`) in their native settings. Pi gets a
project-local `.pi/extensions/stdd.js` extension that runs the same command on
`session_start` and `session_compact`, then queues its output for the next
model turn. The `compact` source is the single context-restoration path;
re-init removes older managed Claude `PostCompact` entries to avoid running the
ritual twice, while preserving unrelated user hooks. Each integration runs
`stdd status --local`, which never calls a forge or the network, so every fresh
context opens with local loop state and the next step already in it — recorded
state instead of recall. When that state is idle, the injected human or JSON
output is neutral: it says that discussion and read-only work require no task
instead of prompting task creation. Hook entries are merged into existing valid
files without duplication. A conflicting Pi extension or invalid JSON settings are
left untouched and a manual instruction is printed instead. Codex hooks and
Pi project extensions remain subject to their host's repository trust review.

With `--session-hook` and `review.guardHook` set to `true`, Claude Code also
receives a `PreToolUse` hook on the edit tools — matcher
`Edit|Write|MultiEdit|NotebookEdit` — running `stdd review --guard --hook`. Claude Code treats its exit 2 as a block and shows the
stderr line to the agent, so an edit attempted while a review request is open
is refused with the request named and the way out stated (wait and record
the verdict, or `stdd review --cleanup`); with no request in flight the guard
exits 0 and the edit proceeds. The guard reads the hook's JSON payload from
stdin and blocks only a target path inside the repository, so writing the
reviewer's result to a file outside the checkout — the subagent route's next
step — is never blocked. The entry is managed like the session hook:
merged into valid settings without duplication, migrated when its command
changes, recognised by its generated-command shape, and removed by the next
init when `review.guardHook` is false again. Codex and Pi get no
guard hook: Codex's hook surface has no pre-tool veto that matches it and
Pi's extension API exposes no tool-call interception, so on those hosts the
method text alone asks the agent not to edit while a review is in flight.

`stdd init --stop-hook` (opt-in, also offered by the interview and
`stdd configure`) wires the other end of the selected native agents. Claude
Code and Codex receive a `Stop` hook running the agent-specific
`stdd stop-hook` protocol, which applies the same judgment as `status --gate`
when the agent tries to finish. Pi has no pre-stop veto event; its project
extension checks the same gate at `agent_settled` and queues at most one
corrective follow-up turn when blocked. It then fails open rather than creating
an unbounded feedback loop, so this is visible corrective continuation, not a
hard stop guarantee. Broken claims — a
checked-but-unproven `[review:]` item, a changes-requested or stale
verdict — block the stop with the reasons fed back; unfinished work
never does, the same as the gate. The command respects
`stop_hook_active` (a blocked stop is never re-blocked into a loop) and
fails open: an internal error exits zero, because a broken hook must
not trap the session. Claude blocks with exit 2 and stderr; Codex exits 0
with its documented `Stop` continuation JSON (`decision: "block"` plus
`reason`); an empty JSON object allows a clean stop. The Codex boundary accepts
exactly `{}`, or exactly the two keys `decision` and `reason`, where the
decision is `"block"` and the reason is a string with non-whitespace content.
It emits compact JSON without changing valid reason text. Extra or missing
keys, whitespace-only reasons, arrays, primitives, malformed or empty output,
and nonzero child results all fail open as `{}`.
Pi treats command failures as fail-open and never sends their output into a
model turn. Merging rules match the session hook.
