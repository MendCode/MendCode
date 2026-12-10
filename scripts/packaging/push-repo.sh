#!/usr/bin/env bash
# Commits a package manager's generated files to the GitHub repository that serves them (the Homebrew tap, the Scoop bucket, the
# Nix flake) and pushes to its main branch. Files the generator did not write are left as they are; nothing is committed when the
# files already match, so a rerun of the release changes nothing.
#
# PUSH_BASE_URL replaces https://github.com (the tests use a local bare repository).
#
# usage: PUSH_TOKEN=<token with contents:write> bash scripts/packaging/push-repo.sh <owner/repo> <generated dir> <commit message>
set -euo pipefail

repo=${1:?owner/repo}
source_dir=${2:?generated directory}
message=${3:?commit message}
: "${PUSH_TOKEN:?PUSH_TOKEN must hold a token that can write to $repo}"
case "$repo" in */*) ;; *) echo "not owner/repo: $repo" >&2; exit 64 ;; esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
auth="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$PUSH_TOKEN" | base64 | tr -d '\n')"
git -c http.extraheader="$auth" clone --quiet --depth 1 "${PUSH_BASE_URL:-https://github.com}/$repo.git" "$work/repo" 2>&1 | grep -v "empty repository" >&2 || true
test -d "$work/repo/.git"
cp -R "$source_dir"/. "$work/repo/"
cd "$work/repo"
git add --all
if git diff --cached --quiet; then
  echo "$repo already has these files; nothing to commit"
  exit 0
fi
git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit --quiet -m "$message"
git -c http.extraheader="$auth" push --quiet origin HEAD:refs/heads/main
echo "pushed $(git rev-parse HEAD) to $repo"
