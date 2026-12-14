# Containers

The running containers (docker; OrbStack's engine on macOS) as a side panel.

## What you see

A **Containers** button in the tab bar opens a side panel listing the running containers with their image, status and ports.

## How it behaves

- **Shell** opens a tab in a shell inside the container; **Logs** follows its log. Both tabs close themselves when done.
- **Stop** runs `docker stop` after a second click.
- "Containers" in the command palette opens the same list as a dialog.

## Watch out

Needs `docker` at `/opt/homebrew/bin/docker`, `/usr/local/bin/docker` or on the PATH.
