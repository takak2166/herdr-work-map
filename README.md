# herdr-work-map

A [Herdr](https://herdr.dev) layout that maps your team's projects, their issues and the coding agents working on them, from Linear, GitHub Projects or Notion. [日本語](README.ja.md)

- Projects on the left, their issues beside them (state, assignee, due date, milestone, what blocks what, linked pull requests), and the agents and headless sessions working on each issue on the right
- An agent belongs to an issue when its tab name, folder or branch carries the issue's key: `ABC-12` (Linear, Notion), `repo#12` or `#12` (GitHub), or a branch named the way `gh issue develop` names one (`12-fix-login`)
- Press an issue or a project to read it in the drawer on the right; press an agent to work in its terminal there
- One source per install, chosen the first time the map opens and changed later from **データの元** on the map

## Sources

| Source | What the map shows | What it needs |
|---|---|---|
| Linear | Your issues, and every issue of the projects you lead or add | A personal API key, entered in the guide |
| GitHub | Your issues under an organization or user, and every issue of the GitHub Projects you add | `gh`, logged in with the `read:project` scope (`gh auth refresh -s read:project`) |
| Notion | Tasks assigned to you, and every task of the projects you add | An internal integration's token, connected to a Project database and a Task database |

For Notion, the Task database needs a relation to the Project database and a **unique ID** column (the map ties agents to tasks by it). Status, person and date columns are found by their type.

Keys are kept in the macOS keychain as `herdr-linear` and `herdr-notion` (elsewhere in `~/.config/herdr-app/data/issue-map/secrets/`, readable only by you).

Writing comments from the drawer, and making an unassigned issue yours by pressing its **未アサイン** chip, work with Linear only; the other sources open the issue in the browser for that. If your Linear key may read and comment but not change issues, save a second one that may as `herdr-linear-write`, in the same place.

## Install

Ask Herdr's agent, naming a version (a git tag; see [CHANGELOG.md](CHANGELOG.md)):

```
Add the layout from github.com/takak2166/herdr-work-map at tag v0.3.0
```

By hand: copy `layouts/work-map.json` and `mods/issue-map/` to the same places under `~/.config/herdr-app/`, merge `keys.json` into yours, then switch with `ctrl-shift-l` (or `layout.switch {name: "work-map"}`).

## What it runs and reads

- Network: Linear's API or Notion's API, with your key; GitHub through `gh`
- Programs: `gh` (issues, projects, pull request states), `hc` (agents' screens, for artifact links), `security` (the keychain, on macOS)
- Files outside its folder: the headless agent sessions of the last days, to show them on their issue: `~/.claude/projects`, `~/.codex/sessions` and `~/.cursor`. What it read of them (their first request and last answer, cut short) stays in `~/.config/herdr-app/data/issue-map/sessions-kept.tsv`, so only changed ones are read again

## Keys

| Key | Does |
|---|---|
| Cmd+Shift+F | Search the map (title, issue key, pull request number) |
| Cmd+Shift+A / E / I | Show only working / done / blocked agents (again: all) |
| Cmd+Shift+Enter | The agent's terminal full size, and back |
| Cmd+R | Read the source again |

## Requirements

- macOS
- `gh`, logged in (pull request states, on github.com and, with a login there too, on a company's own `<name>.ghe.com`; the GitHub source)

## License

MIT
