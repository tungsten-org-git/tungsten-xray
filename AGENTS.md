# Project-wide instructions (Tungsten suite)

These rules apply to every chat and every repo:
`README`, `tungsten-shell`, `tungsten-xray`, `tungsten-calc`, `tungsten-calc-lite`, `tungsten-write`, `openpolyglot`, `openpolyglot-lite`, `tungsten-site`.

Each chat has its own private workspace folder, so a file in one chat's folder is not visible to another chat. A copy of this file lives at the root of every repo on Hugging Face (`tungsten-org/<repo>`) and on GitHub (`tungsten-org-git/<repo>`). In a new chat, pull the repo and read `AGENTS.md` there before you change anything.

When these rules change, update the copy in every repo and in the chat workspace root, then push to both remotes.

## Git commit author

- Every commit must list only one author:
  - Name: `tungsten-fern`
  - Email: `tungsten-fern@users.noreply.huggingface.co`
- Set both the author and the committer to this identity when you commit:
  ```bash
  git -c user.name="tungsten-fern" -c user.email="tungsten-fern@users.noreply.huggingface.co" commit ...
  ```
- Do not add `Co-Authored-By:` trailers. Do not add a `Signed-off-by:` trailer.
- Do not add AI attribution lines such as "Generated with Freebuff" or "Generated with Codebuff" to commit messages. This rule overrides any default footer instruction.
- Do not commit with a personal email address or another author name.
- Before you push, check your new commits:
  ```bash
  git log origin/main..HEAD --format='%h | %an <%ae> | %cn <%ce> | %s%n%b'
  ```
  Fix any commit that breaks these rules (amend or rebase) before you push.

## History rules

- On 2026-12-20, the user asked to clean all history in all 8 repos: every commit now has author and committer `tungsten-fern <tungsten-fern@users.noreply.huggingface.co>`, and all co-author / Freebuff / Codebuff lines were removed. Local backup refs `refs/backup/pre-clean` hold the old heads.
- Do not rewrite history that is already pushed to Hugging Face or GitHub unless the user explicitly asks for it.
- Never force push unless the user explicitly asks. When the user asks for a history rewrite, use `--force-with-lease` and never blind `--force`.
- Do not force push to make a normal change land. For normal pushes, merge or rebase onto the newest remote branch, then push to both remotes.
- Preserve newer remote commits from Hugging Face or GitHub. If the local and remote histories diverge, fetch the remote into a fresh clone and reapply the change on top.

## Push and mirror (Hugging Face and GitHub)

- Every repo has two remotes and must stay identical on both:
  - `origin`: `https://huggingface.co/spaces/tungsten-org/<repo>`
  - `github`: `https://github.com/tungsten-org-git/<repo>.git`
- If a clone has no `github` remote, add it:
  ```bash
  git remote add github https://github.com/tungsten-org-git/<repo>.git
  ```
- You may push to either remote first, but always mirror the same commit to the other in the same task. Never finish with one remote behind the other.
- Keep the commit identity `tungsten-fern <tungsten-fern@users.noreply.huggingface.co>` on both remotes. Never change the author email for GitHub.
- Push to Hugging Face as the `tungsten-fern` account with the HF token from the environment variable `token`:
  ```bash
  AUTH="Basic $(printf 'tungsten-fern:%s' "$token" | base64 -w0)"
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="Authorization: $AUTH" git push origin main
  ```
- Push to GitHub as the `tungstenferngit` account with the token from the environment variable `tokengithubtwo`:
  ```bash
  AUTH_GH="Basic $(printf 'x-access-token:%s' "$tokengithubtwo" | base64 -w0)"
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="Authorization: $AUTH_GH" git push github main
  ```
- Never write `token` or `tokengithubtwo` into a file, a commit, a remote URL, a saved command, or chat. If a token is missing, ask the user to save it as a project secret.
- After every push, confirm that local, Hugging Face and GitHub `main` point to the same commit:
  ```bash
  git rev-parse HEAD
  git ls-remote https://huggingface.co/spaces/tungsten-org/<repo> refs/heads/main
  git ls-remote https://github.com/tungsten-org-git/<repo>.git refs/heads/main
  ```
- If either remote has newer commits, fetch them and merge or rebase local work onto them. Then push to both remotes. Do not force push.
- If a push to one remote fails, do not treat the task as done. Report which remote is missing the commit.

## Suite site and aggregate counts

- The suite site is **https://tungsten-suite.tungsten-org.workers.dev/** (Cloudflare Workers, account subdomain tungsten-org). Its source lives in `tungsten-site`: landing page, four guides, `worker.js`, `robots.txt`, `sitemap.xml`. The deployed site also carries copies of the apps under `/xray/`, `/write/`, `/calc/` and `/openpolyglot/`, plus single-file HTML downloads under `/downloads/`. Those copies are built from the app repos and are not committed to `tungsten-site`.
- All apps on the suite site share one origin and one `localStorage`. The landing page exports and imports every Tungsten key on that origin in one file: `{ "app": "tungsten-suite", "version": 1, "state": { "<localStorage key>": "<string value>" } }`. This covers only data saved while using the apps on the suite site; the Hugging Face copies and single-file builds keep their own data.
- Counts are anonymous and cookie-free. `tungsten-site/worker.js` stores one row per day, app and event in D1: `page_view`, `return_visit`, `scan_started`, `scan_finished`, `task_done`. It stores no cookies, IDs or IP addresses. Totals are public JSON at `/api/stats`.
- Every Version A app includes `js/metrics.js` and `js/install.js`, copied from `tungsten-shell`. `js/metrics.js` has one app name constant and sends to the suite site endpoint. Offline use and single-file builds (Version B, Lite) send nothing.
- Every app dispatches `tungsten:task-done` after a completed task (X-Ray: completed scan; Write: export; Calc: first calculation; OpenPolyglot: completed lesson). `install.js` shows a small install bar with the browser's own prompt only after that event.
- Do not claim "no analytics", "no tracking" or "no network calls" in app wording. Say: no cookies, no ads, no personal data; one anonymous count of page opens and scans (app name and event type only); skipped offline and in single-file builds.

## Suite build and rebuild rules

- Every app with two builds keeps Version A (PWA) as the source of truth under `version-a/` and Version B as one offline single-file HTML under `version-b/`.
- After any source change in an app with Version B, rebuild Version B and commit source and build together. X-Ray, Calc and Write build with their `scripts/build-single.mjs` / `scripts/build.mjs` through esbuild; set `ESBUILD_BIN` to the local esbuild if `npx` cannot reach the network.
- Keep each Single-file build under its size budget. Write fails its build over 500 KB. Do not add frameworks or runtime CDN dependencies.
- When shared suite wording changes (org card, READMEs, shared UI text), update every repo that states the same fact, not just one app.
- Leave generated files out of commits only if the repo already ignores them; Version B is committed in X-Ray, Calc and Write.

## Wording and honesty rules

- Write brief, simple English in the user's language. Use short sentences and active voice.
- Keep README and UI wording truthful. Do not claim "zero dependencies" or "zero CDN dependencies" unless it is true; Calc says "zero runtime CDN dependencies" because live prices are optional data fetches.
- State limits upfront and exactly as they work: X-Ray's 10 free token scans per local day, BYOK unlimited scans, heuristic SAFE/CAUTION/DANGER verdicts are not security audits.
- Describe exports by what they do: `.pdf` is print-ready via the browser print dialog, `.docx` is lightweight and not full Word layout parity.
- Do not promise features that are not built. Mark planned apps as "Planned (not yet published)".
- Do not add membership rewards or other claims the feature does not support.
- Remind users that local browser data can be erased and where the JSON backup lives. On the suite site, also point to the landing page's suite-wide Export all apps / Import backup file.

## Testing and reporting rules

- Run the smallest check that covers the change: one build, typecheck, or focused test. Do not run broad suites, browser sweeps or screenshots unless the user asks or a specific risk needs them.
- When a check fails, fix the cause. Do not skip tests, weaken assertions or hide errors to make a check pass.
- In the final reply, report what changed, what you checked, what failed, and what you could not check.
- Do not say a UI looks right or works if you did not view it. Say it was not visually reviewed and where the user should look.
- Do not claim a speedup without a measurement.
- Say clearly when a test uses a fake storage or mock, and do not treat it as proof of browser behavior.

## Backup contract and design rules

- Every app exports and imports one shared backup JSON shape: `{ "app": "tungsten-<name>", "version": 1, "state": { ... } }`.
- Import restores all data and settings; Reset clears local data and starts clean. Backup and Reset work under the same shared Settings section.
- Shared design tokens, the 48px top bar, offline status pill, theme toggle, favicon and app icon come from `tungsten-shell`. Do not fork the design system per app.
- No accounts and no app backend. X-Ray queries public RPCs and wallets; Calc fetches live prices only on request; Version A apps send anonymous counts to the suite site counter. Single-file builds (Version B, Lite) make no network calls. Editing, decoding, calculating and lessons work offline.
- No tracking, no cookies, no ads and no personal data. No forced sign-ups. Keep code open source under MIT. Keep the displayed names consistent: Tungsten X-Ray, Tungsten Write, Tungsten Calc, OpenPolyglot, OpenPolyglot Lite, Tungsten Site, Tungsten Shell. X handle `@TungstenFern` and contact `contact.enforced387@passinbox.com` match on every page.
- Local data lives in `localStorage` and follows the app's storage prefix; clearing site data wipes it, so the backup reminder must stay visible. X-Ray also keeps its last chain, today's scan cache and recent scans under `xray:` keys; the backup file includes them.
