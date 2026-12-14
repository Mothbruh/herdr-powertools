# Pull Requests

Pull requests as a side panel and as a pane.

## What you see

A **PRs** button in the tab bar opens a side panel with three foldable lists: the pull requests waiting on your review, your own open ones, and your recently merged ones. It shows the repo of the space on screen, or every repo. A click on a row opens the pull request in a pane beside the focused pane: description, checks, changed files, conversation and review threads.

## How it behaves

- From the pane you can comment, reply to a review thread, resolve it, approve, or request changes. Approve and Request changes need a second click. Everything is sent with `gh` as you.
- **Diff** opens the whole change in nvim (diffview.nvim) in a new tab, from the local checkout of the repo; without one it shows `gh pr diff`.
- Comments on a new line of the diff are not supported: use GitHub for those.

## Built from

`pr-list` (the panel and the pane, written for this fork) and `pr-feed`, which fetches the lists every 5 minutes into shared `squirrel.github`. `pr-feed` is the GitHub loop of the top bar of PostHog's Dopamine Squirrel pack (MIT, see NOTICE). The panel is the child `prs` of the layout's `panel-body`; `tabs-names` draws its button.

## Watch out

Needs an authenticated `gh`. The Diff button needs `nvim` with diffview.nvim.
