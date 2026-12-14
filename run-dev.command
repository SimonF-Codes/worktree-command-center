#!/bin/bash
# Launch the Worktree Command Center DEV build on macOS (runs from source via npm).
# Double-click this file in Finder to start it. The Terminal window that opens is the build
# log; keep it open while you use the app, and close the app to end it. The macOS twin of
# run-dev.bat.
cd "$(dirname "$0")" || exit 1
# Finder starts .command files in a login shell, so node, npm and claude resolve as they do
# in your own Terminal.
export DISABLE_AUTOUPDATER=1
echo "Starting Worktree Command Center (dev build)..."
npm start
echo
read -n 1 -s -r -p "App exited. Press any key to close this window."
