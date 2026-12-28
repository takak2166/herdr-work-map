# Changelog

## v0.3.0

### New

- Pull requests on a company's own GitHub (`<name>.ghe.com`) show their number and state as github.com's do.
  Sign `gh` in to that GitHub too. In a window that also has the herdr-pr-review layout's screen, opening
  them there takes its v0.16.0 or later.

### Fixed

- A pull request whose repository moved to another GitHub no longer stays open for good: it shows, and opens,
  as it is in the new place.

## v0.2.0

### New

- Linear: every issue of the projects you lead is on the map, without adding them. Take one off with its
  card's remove button.
- Linear: an issue nobody has shows a dashed `未アサイン` chip; press it to make the issue yours. If your key
  may not change issues, save one that may as `herdr-linear-write` (see the README).
- Choose a project's color on its card.
- Linear: a project's progress is Linear's own figure, in %. Issues finished long ago now count.

### Faster

- Headless sessions are read again only when they changed, and pull request states come in one request.
- The map draws faster with many sessions and many pull requests.

### Fixed

- Enter in a comment starts a new line. It used to send the comment half written; only Cmd+Enter sends now.
- A comment's draft no longer gets lost or mixed up when you open another issue while it is sent.
- The up and down buttons of a project card move it past the next card shown.
- Searching, filtering or `ターミナル` while only the terminals show goes back to the map.
- The drawer's buttons stay in sight in a narrow window.
- A running session no longer jumps to its end while you read further up.
- The drawer no longer opens by itself at the start, and a closed space no longer hides the agents.
- Duplicate issues are left off the map, and a project that moved to another team keeps its sessions.

The bar, the map and the drawer have a tidier look.

## v0.1.0

- The map of projects, issues and agents, read from Linear, GitHub Projects or Notion, chosen in a guide the first time the map opens
- The drawer: an issue's or project's text and comments, an agent's terminal, a headless session's transcript
