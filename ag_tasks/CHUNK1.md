CHUNK 1 (lostfound): tasks T7, T7b, T8, T13, in this order.
Worklog file: ag_tasks/logs/CHUNK1_worklog.md
Baseline after T6 (do not re-measure everything; compare only what a task touches):
- server tests: 14 passed, 49 failed. The failures are "no database" and are not caused by our changes. The passed count must not drop.
- client: typecheck 10 errors, lint 44 errors + 4 warnings, build passes. Error counts must not increase.

PRE-CHECK (log the output; STOP if anything differs)
1. git checkout dept-fixes ; git fetch origin ; git merge --ff-only origin/main
2. git status --short (only untracked ag_tasks and "to fix.txt" are allowed)
3. Confirm T6 is present: server/middleware/rateLimiters.js contains "getRequesterKey". If not, STOP: the user must merge T6 first.
4. Record "git log --oneline -1" as CHUNK1 START in PROGRESS.txt.

=== T7: College email rule + honest verification-email errors ===
Why: any email can register today, and "resend verification" says "sent" even when sending failed. Only @msrit.edu students should self-register.
Verify first (no edits yet; log findings):
1. server/controllers/authController.js: registerUser computes emailNorm before User.findOne; resendVerification awaits sendVerificationEmail and ignores its return value.
2. server/utils/email.js: sendVerificationEmail returns true when no SMTP transporter exists (it only logs), false when sending throws.
3. server/controllers/userController.js updateProfile: where an email change is staged (pendingEmail) and what it does with sendVerificationEmail's result. Report only; do not change that handling.
4. server/tests and tests/: list the distinct email domains used when registering users or changing profile email, and any test that mocks server/utils/email or asserts resend-verification responses.
5. client/src/pages/Register.tsx: the email input.
Change:
A. email.js: add and export getAllowedEmailDomain() and isAllowedStudentEmail(email). Domain = (process.env.ALLOWED_EMAIL_DOMAIN || 'msrit.edu'), trimmed, lowercased, leading '@' removed. isAllowedStudentEmail returns true only if email is a string and, after trim + lowercase, it has no whitespace, exactly one '@', a non-empty part before it, and the part after it equals the domain exactly (no subdomains, no suffix tricks).
B. authController.registerUser: right after emailNorm is computed and before any database call, if !isAllowedStudentEmail(emailNorm) respond 400 { message: "Please register with your college email address (@" + domain + ")." }.
C. userController.updateProfile: when the submitted email differs from the current one and the user's role is 'user' (or missing), apply the same check before staging the change, with the same 400 message. Faculty and admin are exempt. Change nothing else there.
D. email.js sendVerificationEmail: if there is no transporter AND process.env.NODE_ENV === 'production': console.error('[email] SMTP not configured; verification email not sent') and return false. Non-production behavior unchanged.
E. authController.resendVerification: keep the boolean returned by sendVerificationEmail; if false, respond 503 { message: "We could not send the verification email right now. Please try again later." }. Leave registerUser's fire-and-forget email call as it is.
F. Register.tsx: placeholder "you@msrit.edu" and one short hint line under the email field: "Use your college email (@msrit.edu)." No other UI change.
G. Tests: in server/tests/security.test.js and tests/e2e/e2e-security-simulation.test.js add exactly one line each, next to the lines that set other process.env values at the top: process.env.ALLOWED_EMAIL_DOMAIN = '<the one domain the tests use>'. If the tests use more than one domain, STOP. Edit nothing else in the tests.
Do not change: login, tokens, rate limits, CORS/CSRF, any other controller.
Security note: this tightens signup. Existing accounts of any domain can still log in.
Checks:
1. node --check on every changed server file.
2. One inline node -e command (create no file) that requires server/utils/email.js with ALLOWED_EMAIL_DOMAIN unset and prints "input -> result" for: a@msrit.edu (true), " A@MSRIT.EDU " (true), a@msrit.edu.evil.com (false), a@evilmsrit.edu (false), a@cse.msrit.edu (false), a@@msrit.edu (false), @msrit.edu (false), "a b@msrit.edu" (false), a@gmail.com (false), empty string (false), null (false). Then set ALLOWED_EMAIL_DOMAIN to " @Campus.edu " and print x@campus.edu (true) and x@msrit.edu (false). Any mismatch: STOP.
3. Server tests: passed count must not drop below 14.
4. Client: npm run build passes; typecheck and lint error counts do not increase.
Commit "T7: college email rule and honest verification errors". Push. Save patch.

=== T7b: Emergency script to verify one user by hand ===
Why: if the email service is down, a student cannot verify and cannot post. The owner needs a safe manual way during the dept test.
Verify first: server/models/User.js fields isVerified, emailVerificationToken, emailVerificationTokenExpires; how server/config/db.js reads MONGO_URI; server/package.json lists dotenv and mongoose.
Change: create ONLY server/scripts/verifyUser.js (CommonJS). Behavior:
- It takes one argument, an email. With no argument: print "Usage: node server/scripts/verifyUser.js <email>" and exit 1 BEFORE connecting to anything.
- Otherwise: load dotenv from server/.env (path built from __dirname), connect with mongoose to process.env.MONGO_URI, find the user by lowercased trimmed email. If none: print "User not found", exit 1.
- Set isVerified = true and emailVerificationToken / emailVerificationTokenExpires to null; save; print "Verified: <email>"; disconnect; exit 0.
- Never print MONGO_URI, passwords, tokens or any other field. Catch errors and print only the error message. No new dependencies.
Checks: node --check server/scripts/verifyUser.js ; run it with no argument and log the usage line and the exit code. Do NOT run it with an email (no database here).
Commit "T7b: manual verify script". Push. Save patch.

=== T8: One custody location control (no free-text Department) ===
Why: the found-item form has a location dropdown AND a free-text "Department" box. A claim's department is custodyDepartment || custodyLocation, and faculty see claims only on an exact department match. If a student types text, the claim never reaches any faculty.
Verify first (no edits yet; log findings):
1. client/src/pages/PostItem.tsx: how the dropdown (CUSTODY_LOCATIONS) and the free-text Department input map to state and to the payload fields custodyLocation / custodyDepartment (exact lines).
2. client/src/pages/ItemDetails.tsx: does the edit form have custody inputs? How is its payload built?
3. server/controllers/itemController.js createItem and updateItem: how custodyLocation, custodyDepartment and custodyStatus are derived.
4. server/controllers/claimController.js createClaim and createManualClaim: how Claim.department is set.
5. client/src/pages/faculty/FacultyDashboard.tsx: how items and claims are matched to the faculty member's department. Report only.
6. server/tests and tests/: any assertion on custodyDepartment or custodyLocation values. If a test would break from the change below, STOP.
Change:
A. PostItem.tsx: remove the free-text Department input and its state. The dropdown stays the only control. The payload sends custodyLocation = selected value and custodyDepartment = the same value when something is selected; empty/null as today when nothing is selected. Remove imports or variables that become unused.
B. ItemDetails.tsx edit form: if it has a free-text department input, same treatment. If it has no custody inputs, no change.
C. itemController.js createItem and updateItem: after the allowed fields are applied and before saving, if the item's custodyLocation is non-empty, set custodyDepartment equal to it (ignore a different client-sent custodyDepartment). If custodyLocation is empty, keep today's behavior. Do not change the custodyStatus logic. Existing items are not migrated.
Do not change: claim logic, faculty logic, the CUSTODY_LOCATIONS list, API response shapes.
Checks: node --check on changed server files; server tests passed count does not drop below 14; client build passes; typecheck and lint error counts do not increase. Say plainly that the DB-backed tests could not run.
Commit "T8: single custody location control". Push. Save patch.

=== T13: Faculty "awaiting confirmation" list filtered on the server ===
Why: FacultyDashboard loads only the newest 100 active found items and filters them in the browser, so older items awaiting confirmation can disappear from the faculty list.
Verify first (no edits yet; log findings):
1. FacultyDashboard.tsx: how items are fetched (fetchItems('found')), every place the result is used (tabs, lists, counts), and which custodyStatus values each place needs.
2. client/src/services/api.ts fetchItems, and every other caller of fetchItems in client/src (grep).
3. server/controllers/itemController.js getItems: supported filters, default limit, whether custodyStatus is among the public fields, and what it always excludes.
Decision rule: continue ONLY if the awaiting-confirmation list can be fetched separately with a custodyStatus filter without changing what any other part of FacultyDashboard shows. Otherwise mark T13 SKIPPED in PROGRESS.txt with the reasons, make no edits, and go to the end of the chunk. SKIPPED is not a failure.
Change:
A. getItems: accept an optional query value custodyStatus. It must be a string and one of the values in the Item schema's custodyStatus enum; anything else gives 400 { message }. When valid, add it to the Mongo filter. All existing filters, the default limit and the response shape stay as they are.
B. api.ts: fetchItems(type?, opts?) where opts may contain custodyStatus; the parameter is added to the request only when given. Existing callers stay unchanged.
C. FacultyDashboard.tsx: fetch the awaiting-confirmation list with custodyStatus 'awaiting_confirmation'. Keep the existing client-side department filters.
Security note: the filter only narrows results; no new data is exposed.
Checks: node --check on changed server files; server tests passed count does not drop below 14; client build passes; typecheck and lint error counts do not increase.
Commit "T13: server-side custody filter for faculty list". Push. Save patch.

=== END OF CHUNK ===
1. Run: git log --oneline -8 ; git status --short ; git diff --stat <CHUNK1 START>..HEAD. Save the output under ag_tasks/logs/raw/.
2. Make sure every task has its patch file in ag_tasks/logs/patches/ and its line in PROGRESS.txt.
3. Send the final chat reply described in RULES.md rule 13. Then STOP.
