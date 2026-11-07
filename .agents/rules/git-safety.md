---
trigger: always_on
---
# Git safety
- Start with `git status --short` and preserve all existing staged, unstaged, and untracked changes.
- Review the diff before and after editing.
- Never commit, push, force-push, reset, clean, rebase, or rewrite history unless explicitly requested.
- Never use destructive cleanup commands to resolve a dirty working tree.
- Do not overwrite user configuration; merge narrowly and explain conflicts.
