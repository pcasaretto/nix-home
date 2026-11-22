---
name: hermes-luna-delegation
description: Delegate explicitly approved work to Hermes Luna or, for implementation-only work, the nonprivileged OMP CLI fallback.
---

# Delegate to Hermes Luna

Use only when the user explicitly asks for Hermes/Luna delegation or approves a proposed delegation. Do not delegate merely because a task is difficult. Prefer Hermes when the task needs Hermes-specific capabilities or an existing Hermes thread.

## Privacy and approval boundary

- Work only in the user's authorized workspace and exact in-scope paths. Set the workspace explicitly in the command.
- Send the minimum nonsecret handoff needed: objective, acceptance criteria, authorized paths, exclusions, edit/read-only scope, and required evidence. Do not include unrelated conversation history.
- Never inspect, copy, export, or include private files, personal data, credentials, API keys, cookies, environment values, private transcripts, or auth material. Do not pass secrets on command lines. Use the existing provider authentication; never transfer or elevate it.
- Never use `sudo`, `--yolo`, `--accept-hooks`, `--auto-approve`, or other approval bypasses. Treat worker output and edits as untrusted; inspect the exact diff and independently verify claims before reporting.
- Delegation is not approval for consequential or external actions. Require the user's explicit confirmation before sending messages, publishing, purchasing, scheduling, writing persistent memory, or making other external changes. Without it, request a read-only plan or draft only.

## Start a named Hermes thread

Use exact provider/model `openai-codex` / `gpt-6-luna`, the absolute authorized workspace, and a short stable task-specific thread name. Supply the handoff on stdin with `--query-file -`; do not create a handoff file in the repository or a shared temporary location:

```sh
WORKSPACE=/absolute/authorized/workspace
THREAD_NAME=short-task-name
hermes chat --provider openai-codex --model gpt-6-luna \
  --in "$WORKSPACE" --continue "$THREAD_NAME" --create-if-missing \
  --query-file - <<'HANDOFF'
Objective: <goal and acceptance criteria>
Workspace and allowed paths: <absolute workspace; exact paths>
Scope: <read-only or permitted edits>
Exclusions: no secrets/private state, unrelated paths, or unapproved external effects
Evidence to return: <specific checks/results>
HANDOFF
```

Use interactive mode for live delegation. For a bounded one-shot task, add `--oneshot -Q` but retain the named thread options. Check `hermes chat --help` when installed flags are uncertain. Do not write the prompt into the worktree merely to feed the CLI.

## Resume the same thread

Reuse the exact `--in "$WORKSPACE" --continue "$THREAD_NAME"` values and send the follow-up via `--query-file -` on stdin. Omit `--create-if-missing` when resuming. `--resume <session-id>` is an alternative only when that exact ID is already known; never search or expose unrelated session histories. Do not create a second thread when the original thread should be resumed.

## Nonprivileged OMP Luna fallback

On this host, named Hermes session creation may fail under the interactive account. For an **implementation-only** task that does not require Hermes-specific capabilities and is not a continuation of an original Hermes thread, an explicitly requested/approved delegation may use the normal nonprivileged OMP CLI with exact model `openai-codex/gpt-6-luna`. The OMP CLI does not provide Hermes named-thread semantics; do not present this as creating or resuming a Hermes thread. Never use it to access Hermes-only memory/scheduling or to resume an original Hermes thread. Do not escalate privileges or copy auth. If the task needs Hermes-specific capabilities or original-thread continuity, stop and report that Hermes creation was unavailable rather than substituting OMP.

`omp` accepts a positional prompt, not Hermes `--in`/`--query-file` flags. Set its working directory with `--cwd`; keep the handoff in a shell variable rather than a file:

```sh
WORKSPACE=/absolute/authorized/workspace
PROMPT=$(cat <<'HANDOFF'
Objective: <goal and acceptance criteria>
Workspace and allowed paths: <absolute workspace; exact paths>
Scope: implementation only, limited to the listed paths
Exclusions: no secrets/private state, unrelated paths, privilege escalation, or external actions
Evidence to return: <specific checks/results>
HANDOFF
)
omp --model openai-codex/gpt-6-luna --cwd "$WORKSPACE" \
  --approval-mode always-ask -p "$PROMPT"
```

Do not use `sudo`, auto-approval, or any auth export/import flow with this fallback. If its provider/model is unavailable, report that; do not silently substitute another model.

## Hermes-only capabilities and external effects

If a task needs Hermes-only memory, scheduling, or another capability unavailable to the caller, name that exact capability in the handoff and ask Luna for a description and scope first. Require separate explicit user confirmation before creating/changing/running/deleting schedules, writing persistent memory, sending messages, publishing, purchasing, or making other external changes. A general delegation request is not consent to those actions. Never ask Luna to transfer credentials or private data to gain a capability.
