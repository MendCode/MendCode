#!/bin/sh
# Installs the `mendcode` binary of a release of MendCode/MendCode.
#   install.sh [--channel stable|beta|nightly] [--tier minimalist|balanced|full]
# MENDCODE_VERSION=<tag> installs one exact release instead (vX.Y.Z, vX.Y.Z-beta.N, vX.Y.Z-nightly.YYYYMMDD.RUN or dev-<sha>).
# --tier (MENDCODE_TIER) is only the first launch's starting configuration, recorded in the install receipt (default balanced):
# it never overwrites a tier or settings that already exist, and `/tier` changes it later; see docs/release.md.
# Every install checks the SHA256 of the binary; with cosign installed it also checks the release workflow's signature, and
# MENDCODE_REQUIRE_SIGNATURE=1 refuses to install without it. A private repository is read through `gh` (gh auth login); see docs/release.md.
#   curl -fsSL https://github.com/MendCode/MendCode/releases/latest/download/install.sh | sh
set -eu

REPO=MendCode/MendCode
BASE=${MENDCODE_DOWNLOAD_BASE:-https://github.com/$REPO/releases}
API=${MENDCODE_API_BASE:-https://api.github.com/repos/$REPO}
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
# A scratch directory for what is read before the install folder is known; the install's own staging folder is added to the cleanup later.
meta=$(mktemp -d) || fail 'cannot create a temporary directory (is the disk full?)'
stage=
cleanup() { rm -rf "$meta"; [ -z "$stage" ] || rm -rf "$stage"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# Every download retries a dropped connection or a busy server before it gives up.
net_options='--retry 3 --retry-delay 2 --connect-timeout 20'
# Why a download failed, in words (curl's exit code, else the HTTP status), with what to do about it.
http_reason() {
  case $1 in
    6|7|28|35|52|56|18) printf 'cannot reach the server; check the network connection and try again' ;;
    23) printf 'cannot write the file (the disk is full or the folder is not writable)' ;;
    *) case $2 in
         403|429) printf 'GitHub refused the request (HTTP %s), usually its limit for anonymous requests; wait a few minutes, or sign in with gh auth login' "$2" ;;
         404) printf 'not found (HTTP 404); the release may not exist or may be private (a private repository needs gh auth login)' ;;
         5??) printf 'GitHub answered HTTP %s; try again in a moment' "$2" ;;
         *) printf 'curl failed (exit %s, HTTP %s)' "$1" "$2" ;;
       esac ;;
  esac
}

channel=${MENDCODE_CHANNEL:-}
tier=${MENDCODE_TIER:-}
force=0
while [ $# -gt 0 ]; do
  case $1 in
    --force) force=1; shift ;;
    --channel) [ $# -ge 2 ] || fail '--channel needs a value'; channel=$2; shift 2 ;;
    --channel=*) channel=${1#--channel=}; shift ;;
    --tier) [ $# -ge 2 ] || fail '--tier needs a value'; tier=$2; shift 2 ;;
    --tier=*) tier=${1#--tier=}; shift ;;
    -h|--help) printf 'usage: install.sh [--channel stable|beta|nightly] [--tier minimalist|balanced|full]\n  MENDCODE_VERSION=<tag> installs one exact release\n  --tier is the first launch'"'"'s starting configuration (default balanced); /tier changes it later\n'; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done
case ${channel:-stable} in
  stable|beta|nightly) ;;
  *) fail 'channel must be stable, beta or nightly' ;;
esac
tier=${tier:-balanced}
case $tier in
  minimalist|balanced|full) ;;
  *) fail 'tier must be minimalist, balanced or full' ;;
esac

case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail 'unsupported OS' ;;
esac
case $(uname -m) in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) fail 'unsupported architecture' ;;
esac
# With no mirror configured and an authenticated GitHub CLI, releases are read through it: that is the only way to read a private repository.
use_gh=0
if [ -z "${MENDCODE_DOWNLOAD_BASE:-}" ] && command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then use_gh=1; fi
if [ "$use_gh" = 0 ]; then command -v curl >/dev/null 2>&1 || fail 'curl is required'; fi
if command -v sha256sum >/dev/null 2>&1; then
  digest() { sha256sum "$1" | awk '{print tolower($1)}'; }
elif command -v shasum >/dev/null 2>&1; then
  digest() { shasum -a 256 "$1" | awk '{print tolower($1)}'; }
else
  fail 'sha256sum or shasum is required'
fi
redirect_protocols='=https'
case $BASE in
  https://*|file://*) ;;
  http://127.0.0.1:*|http://localhost:*) redirect_protocols='=http,https' ;;
  *) fail 'download base must be HTTPS, file:// or loopback HTTP' ;;
esac
case $API in
  https://*|http://127.0.0.1:*|http://localhost:*) ;;
  *) fail 'API base must be HTTPS or loopback HTTP' ;;
esac
BASE=${BASE%/}
API=${API%/}
# With cosign the release workflow's signature is checked too; without it the SHA256 alone, and the output says so.
# MENDCODE_REQUIRE_SIGNATURE=1 makes the signature mandatory. (MENDCODE_ALLOW_UNSIGNED=1, the old opt-in, is now the default.)
have_cosign=0
if command -v cosign >/dev/null 2>&1; then
  have_cosign=1
elif [ "${MENDCODE_REQUIRE_SIGNATURE:-0}" = 1 ]; then
  fail 'cosign is required by MENDCODE_REQUIRE_SIGNATURE=1 to verify the release signature (install cosign 2.6.1 or newer)'
fi

# Reads "tag<TAB>prerelease" lines and prints the newest tag the channel takes: its own and every steadier channel's (beta also
# stable, nightly also beta and stable), so a newer stable wins and a channel with no release yet installs the stable one.
# Ordered as semver: version, then a version's betas < its nightlies < the version itself, then beta number or date and run.
newest_tag() {
  awk -F '\t' -v channel="$1" '
    function pad(n) { return sprintf("%09d", n) }
    BEGIN { takes["stable"] = " stable "; takes["beta"] = " stable beta "; takes["nightly"] = " stable beta nightly " }
    {
      tag = $1; pre = $2; key = ""; kind = ""
      split(tag, p, /[v.-]/)
      if (pre == "false" && tag ~ /^v[0-9]+\.[0-9]+\.[0-9]+$/) { kind = "stable"; key = pad(p[2]) pad(p[3]) pad(p[4]) "3" pad(0) pad(0) }
      else if (pre == "true" && tag ~ /^v[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+$/) { kind = "beta"; key = pad(p[2]) pad(p[3]) pad(p[4]) "1" pad(p[6]) pad(0) }
      else if (pre == "true" && tag ~ /^v[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]\.[0-9]+$/) { kind = "nightly"; key = pad(p[2]) pad(p[3]) pad(p[4]) "2" pad(p[6]) pad(p[7]) }
      if (key != "" && index(takes[channel], " " kind " ") && key > best) { best = key; found = tag }
    }
    END { if (found == "") exit 1; print found }'
}

# GET $1 into file $2 (extra curl options after them). Fails on a network error or an HTTP error status and leaves the words for it in
# $reason. $2 only ever holds a complete, successful answer. A progress bar shows for a download on a terminal when $show_bar is 1.
reason=
show_bar=0
http_fetch() {
  url_=$1 out_=$2; shift 2
  reason=
  # Nothing of curl is printed but the bar: the reason below says what went wrong.
  if [ "$show_bar" = 1 ] && [ -t 2 ]; then bar_=-#; else bar_=-s; fi
  http_code=$(curl -q -L $bar_ $net_options --proto '=https,file,http' --proto-redir "$redirect_protocols" "$@" -w '%{http_code}' -o "$out_.part" "$url_") && curl_rc=0 || curl_rc=$?
  case $http_code in 4??|5??) curl_rc=22 ;; esac
  if [ "$curl_rc" != 0 ]; then
    reason=$(http_reason "$curl_rc" "$http_code")
    rm -f "$out_.part"
    return 1
  fi
  mv -f "$out_.part" "$out_"
}

# Copies one file of the release tagged $1 into directory $2, quietly; fails when there is no such release or file.
fetch_file() {
  if [ "$use_gh" = 1 ]; then
    gh release download "$1" --repo "$REPO" --pattern "$3" --dir "$2" >/dev/null 2>&1
  else
    http_fetch "$BASE/download/$1/$3" "$2/$3"
  fi
}

# Nightlies live on one moving release tagged `nightly`, replaced by every build; the tag of the build it holds (the one the binaries,
# the checksums and the signatures are named and signed under) is read from its SHA256SUMS. Prints it, or nothing when there is none.
moving_nightly() {
  probe=$(mktemp -d) || return 0
  builds=
  if fetch_file nightly "$probe" SHA256SUMS; then
    builds=$(awk -v suffix="-$os-$arch" '
      { sub(/\r$/, ""); file = $2; sub(/^\*/, "", file) }
      file ~ /^mendcode-[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]\.[0-9]+-/ && substr(file, length(file) - length(suffix) + 1) == suffix {
        version = substr(file, 10, length(file) - 9 - length(suffix)); print "v" version "\ttrue" }' "$probe/SHA256SUMS" | newest_tag nightly) || builds=
  fi
  rm -rf "$probe"
  printf '%s' "$builds"
}

# For the nightly channel, a listing that has the moving `nightly` release also gets the tag of the build it holds.
with_moving_nightly() {
  if [ "$channel" = nightly ] && printf '%s\n' "$1" | grep -q "^nightly$(printf '\t')true\$"; then
    built=$(moving_nightly)
    if [ -n "$built" ]; then printf '%s\n%s\ttrue\n' "$1" "$built"; return 0; fi
  fi
  printf '%s\n' "$1"
}

tag=${MENDCODE_VERSION:-}
if [ -n "$tag" ] && [ -n "$channel" ]; then fail 'MENDCODE_VERSION names one release; it cannot be combined with a channel'; fi
if [ -z "$tag" ]; then
  channel=${channel:-stable}
  if [ "$use_gh" = 1 ]; then
    listing=$(gh release list --repo "$REPO" --limit 100 --json tagName,isPrerelease,isDraft --jq '.[] | select(.isDraft | not) | "\(.tagName)\t\(.isPrerelease)"') || fail "cannot list the releases of $REPO with gh"
    listing=$(with_moving_nightly "$listing")
    tag=$(printf '%s\n' "$listing" | newest_tag "$channel") || fail "no $channel release found in $REPO"
  elif [ "$channel" = stable ]; then
    latest=$(curl -q -fsSL $net_options --proto '=https,file,http' --proto-redir "$redirect_protocols" -o /dev/null -w '%{url_effective}' "$BASE/latest") || fail "cannot resolve the latest release: check the network connection and try again (a private repository needs the GitHub CLI: install gh and run gh auth login)"
    tag=${latest##*/}
  else
    http_fetch "$API/releases?per_page=100" "$meta/releases.json" -H 'Accept: application/vnd.github+json' || fail "cannot list the releases of $REPO: $reason"
    listing=$(grep -oE '"(tag_name|prerelease)": *("[^"]*"|true|false)' "$meta/releases.json" | sed -E 's/^"([a-z_]+)": *"?([^"]*)"?$/\1 \2/' | awk '$1 == "tag_name" { tag = $2 } $1 == "prerelease" && tag != "" { print tag "\t" $2; tag = "" }') || true
    listing=$(with_moving_nightly "$listing")
    tag=$(printf '%s\n' "$listing" | newest_tag "$channel") || fail "no $channel release found in $REPO"
  fi
fi
case $tag in v*|dev-*) ;; *) tag=v$tag ;; esac
printf '%s\n' "$tag" | LC_ALL=C grep -Eq '^(v[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(-beta\.[0-9]{1,9}|-nightly\.[0-9]{8}\.[1-9][0-9]{0,8})?|dev-[0-9a-f]{7,40})$' || fail 'unsupported release version'
version=${tag#v}
asset=mendcode-$version-$os-$arch
# The files of the build the moving nightly release holds are under that release's tag; every other release has its own.
rel=$tag
case $tag in *-nightly.*) [ "$(moving_nightly)" != "$tag" ] || rel=nightly ;; esac
url=$BASE/download/$rel
install_dir=${MENDCODE_INSTALL_DIR:-$HOME/.local/bin}
if [ -x "$install_dir/mendcode" ]; then
  current=$("$install_dir/mendcode" --version 2>/dev/null | awk 'NR == 1 { print $1 }') || current=
  case $current in v*|dev-*) current_tag=$current ;; *) current_tag=v$current ;; esac
  if [ "$current_tag" != "$tag" ]; then
    current_pre=false; case $current_tag in *-*) current_pre=true ;; esac
    target_pre=false; case $tag in *-*) target_pre=true ;; esac
    newest=$(printf '%s\t%s\n%s\t%s\n' "$current_tag" "$current_pre" "$tag" "$target_pre" | newest_tag nightly) || newest=
    if [ "$newest" = "$current_tag" ]; then
      printf 'warning: downgrade %s → %s\n' "$current_tag" "$tag" >&2
      [ "$force" = 1 ] || fail 'refusing to replace a newer binary; use --force to downgrade'
    fi
  fi
fi
mkdir -p "$install_dir" 2>/dev/null || fail "cannot create $install_dir; set MENDCODE_INSTALL_DIR to a folder you can write to"
# A stage left behind by an install that was killed (its process is gone) is removed; one still running is left alone.
for old in "$install_dir"/.mendcode-install.*; do
  [ -d "$old" ] || continue
  owner=${old##*/.mendcode-install.}
  case $owner in
    *.*) owner=${owner%%.*}; case $owner in ''|*[!0-9]*) continue ;; esac; kill -0 "$owner" 2>/dev/null || rm -rf "$old" ;;
  esac
done
stage=$(mktemp -d "$install_dir/.mendcode-install.$$.XXXXXX") || fail "cannot write to $install_dir (the disk is full or the folder is not writable); set MENDCODE_INSTALL_DIR to another folder"
printf 'Installing mendcode %s (%s-%s, %s)\n' "$version" "$os" "$arch" "${channel:-$tag}"
download() {
  if [ "$use_gh" = 1 ]; then
    reason=
    gh release download "$rel" --repo "$REPO" --pattern "$1" --dir "$stage" >/dev/null 2>&1
  else
    http_fetch "$url/$1" "$stage/$1"
  fi
}
fetch() { download "$1" || fail "cannot download $1 of $tag${reason:+: $reason}"; }
fetch SHA256SUMS
expected=$(awk -v name="$asset" '
  { sub(/\r$/, ""); file=$2; sub(/^\*/, "", file)
    if (file == name) { count++; sum=tolower($1) } }
  END { if (count != 1 || length(sum) != 64 || sum ~ /[^0-9a-f]/) exit 1; print sum }
' "$stage/SHA256SUMS") || fail "missing or duplicate checksum for $asset (is $os-$arch published for $tag?)"
show_bar=1
fetch "$asset"
show_bar=0
actual=$(digest "$stage/$asset")
[ "$actual" = "$expected" ] || fail "$asset does not match SHA256SUMS; nothing was installed, try again"
if [ "$have_cosign" = 1 ]; then
  identity=https://github.com/$REPO/.github/workflows/release.yml@refs/tags/$tag
  for file in SHA256SUMS "$asset"; do
    download "$file.sigstore.json" || fail "$tag has no signature bundle $file.sigstore.json"
    TUF_ROOT="$stage/tuf" XDG_CACHE_HOME="$stage/cache" cosign verify-blob --bundle "$stage/$file.sigstore.json" \
      --certificate-identity "$identity" \
      --certificate-oidc-issuer https://token.actions.githubusercontent.com "$stage/$file" || fail "invalid cosign signature for $file"
  done
  printf 'Verified SHA256 and the cosign signature of %s\n' "$tag"
else
  printf 'Verified the SHA256 of %s; cosign is not installed, so its signature was not checked (install cosign to check it)\n' "$tag"
fi
chmod 755 "$stage/$asset"
# The download must start on this machine before it takes the working one's place (a wrong C library or a damaged file stops here).
if ! ran=$("$stage/$asset" --version 2>&1); then
  fail "the downloaded mendcode does not start on this machine (${ran%%
*}); nothing was replaced. Your system may be unsupported (Linux needs glibc; Alpine is not supported)"
fi
# The program being replaced stays beside the new one as mendcode.prev (a second name for the same file: no extra space until it is replaced).
if [ -f "$install_dir/mendcode" ]; then ln -f "$install_dir/mendcode" "$install_dir/mendcode.prev" 2>/dev/null || :; fi
mv -f "$stage/$asset" "$install_dir/mendcode" || fail "cannot replace $install_dir/mendcode; the installed one is unchanged"
printf 'schema=mendcode.install.v1\nbinary=mendcode\nsha256=%s\ntier=%s\n' "$actual" "$tier" > "$stage/ownership"
mv -f "$stage/ownership" "$install_dir/.mendcode-install"
# An earlier installer's receipt, under the old name; the new one replaces it.
rm -f "$install_dir/.mendcode-v2-install"
printf 'Installed mendcode %s to %s/mendcode (starting tier: %s)\n' "$version" "$install_dir" "$tier"
# The installed binary runs: its own --version is the proof, not the download.
if ran=$("$install_dir/mendcode" --version 2>&1); then
  printf '✓ mendcode runs: %s\n' "${ran%%
*}"
else
  printf '✗ mendcode did not start: %s\n' "${ran%%
*}"
fi
case ":$PATH:" in
  *":$install_dir:"*)
    printf '✓ %s is on PATH\n' "$install_dir"
    printf 'Run mendcode to start; mendcode doctor checks the installation. mendcode upgrade updates it; --channel beta or nightly switches channel.\n' ;;
  *)
    printf '✗ %s is not on PATH. Add it for your shell, open a new terminal, then run mendcode:\n' "$install_dir"
    shell_name=${SHELL:-}
    case "${shell_name##*/}" in
      zsh) printf "  echo 'export PATH=\"%s:\$PATH\"' >> ~/.zshrc\n" "$install_dir" ;;
      bash) if [ "$(uname -s)" = Darwin ]; then rc='~/.bash_profile'; else rc='~/.bashrc'; fi
        printf "  echo 'export PATH=\"%s:\$PATH\"' >> %s\n" "$install_dir" "$rc" ;;
      fish) printf "  fish_add_path '%s'\n" "$install_dir" ;;
      *) printf '  export PATH="%s:$PATH"\n' "$install_dir" ;;
    esac ;;
esac
# Service installation is explicit; it does not start the daemon in this shell.
if [ "${MENDCODE_INSTALL_SERVICE:-0}" = 1 ]; then
  service_dir="${MENDCODE_DIR:-${MENDCODE_V2_DIR:-}}"
  if [ -n "$service_dir" ]; then
    "$install_dir/mendcode" daemon service install --dir "$service_dir"
  else
    "$install_dir/mendcode" daemon service install
  fi
fi
