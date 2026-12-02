#!/usr/bin/env bash
# Pi supplies its own packages (@earendil-works/*) to extensions through a module
# mapping that only covers the package Pi loads. A managed npm package that
# imports another managed package therefore resolves the host packages from
# ~/.pi/agent/npm/node_modules, where they are not installed. Expose the active
# release's @earendil-works tree there so those imports resolve.
set -euo pipefail

pi_agent_dir="${PI_AGENT_DIR:-$HOME/.pi/agent}"
npm_node_modules="$pi_agent_dir/npm/node_modules"
host_link="$npm_node_modules/@earendil-works"
version_file="$pi_agent_dir/install/current-version"

# Without a managed npm tree Pi has installed no registry package, so there is
# nothing to resolve and nothing to link.
[ -d "$npm_node_modules" ] || exit 0

if [ ! -r "$version_file" ]; then
  printf 'ERROR: %s is missing; cannot resolve the active Pi release.\n' "$version_file" >&2
  exit 1
fi
IFS= read -r current_version < "$version_file" || true
host_dir="$pi_agent_dir/install/releases/${current_version:-}/node_modules/@earendil-works"
if [ -z "${current_version:-}" ] || [ ! -d "$host_dir" ]; then
  printf 'ERROR: the active Pi release does not contain %s.\n' "$host_dir" >&2
  exit 1
fi

if [ -L "$host_link" ]; then
  if [ "$(readlink "$host_link")" = "$host_dir" ]; then
    exit 0
  fi
  rm -f "$host_link"
elif [ -d "$host_link" ]; then
  printf 'ERROR: %s is a real directory; remove it so setup can link the active release.\n' "$host_link" >&2
  exit 1
fi

ln -s "$host_dir" "$host_link"
if [ ! -d "$host_link/pi-coding-agent" ]; then
  printf 'ERROR: %s does not resolve to the Pi host packages.\n' "$host_link" >&2
  exit 1
fi
printf 'Linked %s -> %s\n' "$host_link" "$host_dir"
