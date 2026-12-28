# Work map

A map of a team's work: projects on the left, their issues beside them, and the coding agents and headless sessions working on each issue on the right, read from Linear, GitHub Projects or Notion. A drawer on the right shows an issue's text and comments, or an agent's live terminal.

## What you see

- **Bar** (46 px, `chrome`, border below): sheet pills (チーム, 個人目標), space pills (すべての space, then each space colored by its agents' status, with a warning icon when one is blocked), and on the right ターミナル (toggles the drawer), + (the shipped `new-menu`), ターミナルのみ / マップに戻る, a search field (230 px, down to 110 where the bar is short of room) and, as one segmented control, the filters すべて, エージェントあり, 入力待ち N, done.
- **Map** (`canvas`): a heading row (PROJECT with a + Project button, ISSUE, AGENT, then データの元: <source> and 再読み込み, whose tooltip says when it was read). Each project is a card 176 px wide (drag the line after PROJECT or ISSUE to resize; 136–360 and 260–720 px) with its progress bar (Linear's own progress in %, else done / all) and color, up, down, move-to-other-sheet and remove buttons. The color button opens twelve colors under the card's buttons, and 自動の色に戻す when one is chosen; choices are kept in `data/issue-map/project-colors.json`. Its issues are rows 36 px high: a state chip in the state's color, the key, the title, blockers (lock + key, `ansi3`), 後続 N, the due date (a warning icon when past), whose it is when not yours (a dashed 未アサイン chip when nobody's), and pull request chips (#n with draft / approved / changes / review 待ち / merged / closed). Milestone headings (name ・ date まで) group the issues. Agent cards sit to the right of their issue, connected by lines in the project's color. Agents tied to no issue are listed at the end.
- **Guide** (in place of the map until a source is chosen, and from データの元): a 560 px card on `canvas` with the three sources, then what each needs (a masked key field, the GitHub owners, the Notion databases and people).
- **Drawer** (right, resizable): a bar with the tabs (or the issue's key and title, 更新, and an open-in-browser button) over the active tab's terminal, an issue (state chip, labels, assignee, project, created, updated, Markdown text, comments), a project (status, progress, lead, dates, text, milestones, updates where the source has them), or a headless session's transcript as a chat.

## How it behaves

- Agent status shows as a dot and a word: 動作中 (working), 入力待ち (blocked), 終了 (done), 待機 (idle). A blocked agent's choices can be answered on its card.
- Pressing an issue row opens it in the drawer; its key opens it in the source's web page. Pressing an agent card shows its terminal in the drawer and gives it the keyboard. A pull request chip opens the pull request in the browser. Pressing 未アサイン makes the issue yours (Linear only); an issue someone took meanwhile stays theirs, and a notice says whose it is.
- + Project opens a search over the source's projects; adding one shows every issue of it. With Linear, the projects you lead are there without adding them, until you take one off with its card's remove button. The map reads the source again every few minutes and on 再読み込み (Cmd+R).
- Changing the source drops the last source's issues at once; each source keeps its own added projects.
- A comment's draft stays with its issue while others are read, and one that could not be sent stays to be sent again.
- Searching, a filter or ターミナル used while only the terminals show goes back to the map.
- Keys: Cmd+Shift+F search, Cmd+Shift+A/E/I filters, Cmd+Shift+Enter full-size terminal, Cmd+R read again.

## Built from

- `layouts/work-map.json`: a column of `bar` (block, `issue-map` role `bar`) and `views` (stack: `map-view`, a row of the `work` stack holding `map` (role `map`) and the `drawer` column, and `agent-view`, a row of `agent-list` (role `list`) and `agent-full` (`{ "agent": "focused" }`)). The drawer holds `drawer-head` (role `drawer-head`) over the `drawer-body` stack: `drawer-agent` (`{ "tab": "active" }` with the shipped `pane` header), `drawer-session` (role `session`), `drawer-issue` (role `issue`), `drawer-changes` (the shipped `changes`).
- `mods/issue-map/`: `main.js` (every role), `source.js` (the three sources, each giving issues as `{ id, key, previous, title, url, state: { name, type, color }, project, mine, assignee, due, milestone, blockedBy, blocking, prs }`), `setup.js` (the guide), `secret.js` (keychain or 0600 file), `data.js` (Linear's GraphQL, pull request states in one `gh api graphql` request to each GitHub (github.com, `<name>.ghe.com`), sessions), `chat.js` (transcripts), shell scripts for headless sessions.
- The source is shared state `issue-map.source`; added projects `issue-map.extra` (Linear) or `issue-map.extra.<source>`.
- Herdr functions: `agents`, `spaces`, `layout`, `shared`/`setShared`, `run` (`layout.select`, `layout.show`, `agent.focus`, `tab.select`, `pane.focus`, `terminal.send_key`), `exec` (`gh`, `security`, `sh`), `hc`, `fetch` (Linear, Notion), `terminalRows`.
- Linear: GraphQL `issues` filtered by assignee, project lead and project. GitHub: `gh api graphql`, ProjectV2 items and `search` for your issues; Status single-select for the state, a date field named like target/due for the due date, `blockedBy`/`blocking`, `closedByPullRequestsReferences`. Notion: API version 2022-06-28, database query with an `or` of the people and relation filters, status groups for the state.

## Watch out

- The drawer keeps the width it was dragged to. In a window with no room for it beside the map at its narrowest (420 px), its right end lies outside the window; the bar measures how much, and the drawer's content keeps clear of it.
- Which issue a session belongs to is asked on every draw; keep the answer until the issues change instead of searching the session's text again.
- Reading every session's record on each scan takes over 10 seconds once there are many; `sessions.sh` keeps what it read, by each record's time and size, and reads only the changed ones.
- Finding `repo#12` in long text with one regular expression (`[\w.-]*#\d+`) takes time growing with the square of a long word; QuickJS then interrupts the render. Find each `#\d+` and read the repo back by hand.
- A pull request whose repository moved to another GitHub stays open for good in the archived copy left behind: ask the other GitHubs `gh` is signed in to for the same number, and take it only when its branch and the moment it was opened are the same (numbers there may mean other pull requests).
- GitHub Projects need the `read:project` scope; `gh auth refresh -s read:project` adds it.
- Notion allows about three calls a second; the reader waits and tries again on 429. Notion's integration user is a bot, so the guide asks who you are.
- Comments and the assignee are written for Linear only. A personal key can be limited to reading and commenting; the map changes the assignee with the key `linear-write` when there is one.
- Views other layouts add (gantt, review, bots) are left out where the layout has no node for them.

## Done when

- With no source chosen, the map shows the guide; choosing GitHub and an organization shows your issues there, and + Project lists that owner's projects.
- Adding a GitHub project shows its issues with their Status, assignee, target date and milestone.
- Pressing an issue shows its text in the drawer, with no comment box for GitHub or Notion.
- A tab named with an issue's key (`repo#12`) puts its agent beside that issue.
- データの元 opens the guide again, and choosing Linear brings back Linear's issues and added projects.
