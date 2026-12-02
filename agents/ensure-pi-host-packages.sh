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
current_version=""
IFS= read -r current_version < "$version_file" || [ -n "$current_version" ] || {
  printf 'ERROR: could not read %s.\n' "$version_file" >&2
  exit 1
}
host_dir="$pi_agent_dir/install/releases/${current_version:-}/node_modules/@earendil-works"
if [ -z "${current_version:-}" ] || [ ! -d "$host_dir" ]; then
  printf 'ERROR: the active Pi release does not contain %s.\n' "$host_dir" >&2
  exit 1
fi

if [ -L "$host_link" ]; then
  rm -f "$host_link"
elif [ -e "$host_link" ] && [ ! -d "$host_link" ]; then
  printf 'ERROR: %s exists and is not a directory; remove it so setup can link the active release.\n' "$host_link" >&2
  exit 1
fi

# Link each host package instead of the whole @earendil-works directory: an
# `npm install` in this tree prunes unknown entries, and pruning a directory
# symlink would delete the packages inside the live Pi release.
mkdir -p "$host_link"
# Links left by an earlier release would resolve a stale package after an
# upgrade, so drop them. Any other link is not this script's to remove.
release_root="$pi_agent_dir/install/releases"
for existing in "$host_link"/*; do
  [ -L "$existing" ] || continue
  current=$(readlink "$existing")
  case "$current" in
    "$host_dir"/*) ;;
    "$release_root"/*/node_modules/@earendil-works/*) rm -f "$existing" ;;
    *)
      printf 'ERROR: %s links to %s, which is neither the active release nor an earlier one; remove it and re-run.\n' "$existing" "$current" >&2
      exit 1
      ;;
  esac
done

linked=0
for package in "$host_dir"/*; do
  [ -d "$package" ] || continue
  name=$(basename "$package")
  target="$host_link/$name"
  if [ -L "$target" ] && [ "$(readlink "$target")" = "$package" ]; then
    linked=$((linked + 1))
    continue
  fi
  if [ -L "$target" ]; then
    rm -f "$target"
  elif [ -e "$target" ]; then
    printf 'ERROR: %s is a real directory, not a link this script owns; remove it and re-run.\n' "$target" >&2
    exit 1
  fi
  ln -s "$package" "$target"
  linked=$((linked + 1))
done

if [ "$linked" -eq 0 ] || [ ! -d "$host_link/pi-coding-agent" ]; then
  printf 'ERROR: %s does not resolve to the Pi host packages.\n' "$host_link" >&2
  exit 1
fi
printf 'Linked %s host packages into %s\n' "$linked" "$host_link"
