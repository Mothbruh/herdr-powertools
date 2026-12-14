# Linear Issues

Your open Linear issues as a side panel, grouped by status.

## What you see

A **Linear** button in the tab bar opens a side panel with the issues assigned to you that are not completed or canceled, under one foldable header per status in board order (In Progress, In Review, Todo, Backlog, and so on). A click shows the issue in a pane beside the focused pane: description, sub-issues and comments.

## How it behaves

- The list refreshes every 5 minutes. A row's arrow opens Linear in the browser.
- The pane offers "Go to space" when a space is named after the ticket.
- In the pane, click the status to list the team's statuses and click one to move the issue. The box at the bottom adds a comment.
- The **+** in the list's header opens a form for a new issue: team, title, description, assigned to you unless unticked.

## Watch out

Needs a Linear personal API key: `$LINEAR_API_KEY`, or the key alone in `~/.config/herdr-app/linear-api-key` or `~/.config/orchestra/linear-api-key` (chmod 600). The key reaches curl on stdin, never a command line.
