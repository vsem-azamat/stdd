---
name: stdd-implement
description: Details of the docs, red, implementation, and verify steps of a change
when: Changing the repository, and a step needs more than the always-on STDD rules say.
---

# Implement

Open the task with `stdd task start "<short name>"`. If another task is
active, do not reset it: finish it, continue it, or ask who owns the checkout.
`stdd status --local` names the next step at any moment.

For each behaviour the change adds or alters:

1. **Docs.** Edit the canonical doc first and record it with
   `stdd docs updated-first <paths>`. If the docs already say it, record
   `stdd docs checked <paths> --reason <why>`; for a change that alters no
   behaviour, `stdd docs not-applicable --reason <why>`. Conflicting docs are
   reconciled before any code.
2. **Red.** Run the smallest test that proves the behaviour through
   `stdd red -- <command>` and check that it fails for the reason you meant.
   For a test written after the code, including a regression test,
   `stdd red --without-impl -- <command>` runs it with the implementation
   removed and restores the tree afterwards; redirect its output outside the
   repository or into a `testGlobs` path.
3. **Code.** Follow the governing architecture and the current code around it.
   Internals are your choice. Stop and ask when the agreed behaviour, a
   committed interface, or the architecture would have to change.
4. **Verify.** Run the affected checks through `stdd verify -- <command>` on
   the final checkout.

Reproduce a defect before fixing it; the reproduction is its regression test.
Visual frontend work is built and checked by eye first; only behaviour inside
it needs a red. Do not put unrelated rules behind one red.

Before the closing review, name the test that proves each sentence you added
or changed in the canonical docs. A missing test is the reviewer's commonest
finding.

In a fresh checkout or worktree run `stdd doctor --readiness` before trusting
a result: a missing install or build produces phantom failures. The git stash
is shared by every worktree of a repository, so keep unfinished work in a
commit.

When a recorded fact surprises you, such as a red graded not genuine or a
verify reported stale, open `method/reference-commands.md`.
