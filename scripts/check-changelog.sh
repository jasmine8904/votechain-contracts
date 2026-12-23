#!/usr/bin/env bash
# check-changelog.sh
#
# Verifies that CHANGELOG.md contains an "Unreleased" entry (or an entry for the
# version being released) since the latest git tag. Exits non-zero when no
# unreleased entry exists, so a release job can fail before tagging.
#
# Usage:
#   scripts/check-changelog.sh [--changelog PATH] [--tag TAG] [--version VERSION]
#
# Environment:
#   CHANGELOG_FILE  Path to the changelog (default: CHANGELOG.md)
#   RELEASE_TAG     Tag to compare against (default: latest git tag)
#   RELEASE_VERSION Version being released (optional; e.g. v1.2.3 or 1.2.3)
#
# Exit codes:
#   0  An unreleased entry exists (or an entry for RELEASE_VERSION exists).
#   1  No unreleased entry found.
#   2  Usage / environment error (missing changelog, git failure, etc.).

set -euo pipefail

CHANGELOG_FILE="${CHANGELOG_FILE:-CHANGELOG.md}"
RELEASE_TAG="${RELEASE_TAG:-}"
RELEASE_VERSION="${RELEASE_VERSION:-}"

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --changelog)
      CHANGELOG_FILE="${2:-}"
      shift 2
      ;;
    --tag)
      RELEASE_TAG="${2:-}"
      shift 2
      ;;
    --version)
      RELEASE_VERSION="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "check-changelog: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ ! -f "$CHANGELOG_FILE" ]]; then
  echo "check-changelog: changelog not found: $CHANGELOG_FILE" >&2
  exit 2
fi

# Resolve the latest tag if one was not supplied.
if [[ -z "$RELEASE_TAG" ]]; then
  if git rev-parse --git-dir >/dev/null 2>&1; then
    RELEASE_TAG="$(git describe --tags --abbrev=0 2>/dev/null || true)"
  fi
fi

# Normalize a version string by stripping a leading "v".
normalize_version() {
  local v="$1"
  v="${v#v}"
  printf '%s' "$v"
}

# Extract the first heading line from the changelog (e.g. "## [Unreleased]").
first_heading() {
  awk '
    /^#{1,6}[[:space:]]/ { print; exit }
  ' "$CHANGELOG_FILE"
}

heading="$(first_heading)"

if [[ -z "$heading" ]]; then
  echo "check-changelog: no headings found in $CHANGELOG_FILE" >&2
  exit 1
fi

# Case 1: an explicit Unreleased section exists at the top of the changelog.
if printf '%s' "$heading" | grep -qiE 'unreleased'; then
  echo "check-changelog: found unreleased entry in $CHANGELOG_FILE"
  exit 0
fi

# Case 2: a version being released has its own entry.
if [[ -n "$RELEASE_VERSION" ]]; then
  want="$(normalize_version "$RELEASE_VERSION")"
  if printf '%s' "$heading" | grep -qE "\[?v?${want}\]?"; then
    echo "check-changelog: found entry for version $RELEASE_VERSION in $CHANGELOG_FILE"
    exit 0
  fi
fi

# Case 3: compare against the latest tag. If the top heading already matches the
# latest tag, there is nothing new documented since that release.
if [[ -n "$RELEASE_TAG" ]]; then
  tag_version="$(normalize_version "$RELEASE_TAG")"
  if printf '%s' "$heading" | grep -qE "\[?v?${tag_version}\]?"; then
    echo "check-changelog: top entry in $CHANGELOG_FILE already matches latest tag '$RELEASE_TAG'; no unreleased entry found" >&2
    exit 1
  fi
fi

echo "check-changelog: no unreleased entry found in $CHANGELOG_FILE (latest tag: '${RELEASE_TAG:-none}')" >&2
exit 1