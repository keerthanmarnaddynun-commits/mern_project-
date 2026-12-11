RULES FOR EVERY TASK (follow strictly)
Project: lostfound (MERN: client/ = React + Vite, server/ = Express + Mongoose). Branch: dept-fixes. OS: Windows (PowerShell).

1. Scope: do only the current task. Touch only the files the task names. No refactors, renames, new dependencies or new files unless the task says so. Keep API response shapes unchanged unless the task says so.
2. Verify first: before editing, open the files and confirm the problem exists as the task describes. If the code differs from the description, STOP and report. Do not guess.
3. If anything unexpected happens (a check fails twice, a file is missing, something is unclear), STOP and report. Maximum 2 attempts per step (one retry), then stop and log. Never improvise or widen scope.
4. Do not create helper, audit, verify, patch or test scripts. Do not edit or delete existing tests unless a task names the exact test or line.
5. Never print, copy or edit secrets (.env values, passwords, tokens, keys). Do not run any deploy command. Never run npm install / npm ci or add dependencies unless the task says so.
6. Git: work only on branch dept-fixes. One commit per task, message "Txx: short title". After each commit run: git push origin dept-fixes. Never push to main, never use --force, never merge into main, never delete branches or tags. If a push fails, log it once and continue.
7. Checks: run the commands the task lists. If a command cannot run here (no database, no browser), write "could not run". Never claim it passed.
8. Wording: do not write "verified", "confirmed", "secure", "robust", "optimal", "production-ready" or "fixed completely" in code comments, logs or reports. Report facts only.
9. Logs (folder ag_tasks/logs/, never committed). Create log files with your file-writing tool (UTF-8), not with shell redirection.
   - Worklog: append to ag_tasks/logs/<CHUNK>_worklog.md after every step: timestamp, step, what you did, commands run, failures, decisions, anything odd. Facts only.
   - Raw outputs: save each check command's full output to ag_tasks/logs/raw/<TASK>_<n>_<short-name>.txt and refer to it in the worklog. Do not paste long outputs in chat.
   - Patch: after each task commit run: git show <commit> --output=ag_tasks/logs/patches/<TASK>.patch
   - Out of scope: if you did anything the task did not ask for, list it in the worklog under "OUT OF SCOPE".
   - ag_tasks/PROGRESS.txt: update after every step. One line per task: <task> | <TODO / IN_PROGRESS / DONE / BLOCKED / SKIPPED> | <commit> | <note>.
10. Security: do not weaken, remove or bypass any existing security measure (limits, validation, auth, CSRF, CORS, headers) unless the task explicitly says so. List every changed security value as before -> after in the worklog.
11. Start of every session (including after a tool switch or a cut-off): read RULES.md, PROGRESS.txt and the current chunk file; run git branch --show-current, git status --short, git log --oneline -3. Resume at the first task that is not DONE. If a task is IN_PROGRESS with uncommitted changes, run git diff --stat, log it, and continue from what already exists. Do not redo finished edits.
12. Hard stops (stop and wait for the user): the end of the chunk; any BLOCKED step; any need for a decision, a new environment variable value, a package install, or a command outside what the task lists.
13. Final chat reply of a chunk (max 25 lines, no code): table of task | status | commit | files changed; "Could not check"; "Surprises"; the path of the log folder.
