#!/usr/bin/env bash
# Simulate slow or unavailable registries without waiting for real timeouts.
set -euo pipefail
source "$(dirname "$0")/../scripts/online-updater.sh"
image_source=nju
version=v0.1.4
digest=$(official_digest "$version")
official="$repository@$digest"
mirror="ghcr.nju.edu.cn/creator2k/beesupport@$digest"
target="$repository:$version"

docker() {
  case "$1 $2" in
    "image inspect") [[ "$3" == "$cached" ]] ;;
    "tag "*) tagged="$2 $3" ;;
    *) echo "Unexpected docker command: $*" >&2; return 1 ;;
  esac
}
timeout() {
  [[ "$1 $2 $4 $5 $6 $7" == "-k 10s docker pull --platform linux/amd64" ]] || return 1
  attempted+=("$3 $8")
  if [[ "$8" == "$mirror" ]]; then return "$mirror_status"; fi
  [[ "$8" == "$official" ]] || return 1
  return "$official_status"
}

for cached in "$mirror" "$official" "$v014_image_id"; do
  attempted=() tagged=""
  pull_image "$version"
  [[ ${#attempted[@]} == 0 && "$tagged" == "$cached $target" ]]
done

cached="" mirror_status=0 official_status=1 attempted=() tagged=""
pull_image "$version"
[[ ${#attempted[@]} == 1 && "${attempted[0]}" == "10m $mirror" && "$tagged" == "$mirror $target" ]]

mirror_status=124 official_status=0 attempted=() tagged=""
pull_image "$version"
[[ "${attempted[*]}" == "10m $mirror 18m $official" && "$tagged" == "$official $target" ]]

official_status=1 attempted=() tagged=""
if pull_image "$version"; then exit 1; fi
[[ "${attempted[*]}" == "10m $mirror 18m $official" && -z "$tagged" ]]

# A 502 from the mirror and a second GHCR error must remain two separate causes.
timeout() {
  if [[ ${8:-} == "$mirror" ]]; then echo 'unexpected status: 502 Bad Gateway' >&2; return 1; fi
  echo 'dial tcp: i/o timeout' >&2; return 1
}
update_diagnostics=
if pull_image "$version"; then exit 1; fi
[[ $update_diagnostics == nju:http502:1:*,ghcr:timeout:1:* ]]
[[ $(base64 -d <<< "${update_diagnostics##*:}") == 'dial tcp: i/o timeout' ]]

# Mainland mode reuses the verified pre-pull or fetches the same digest from 1ms.
image_source=1ms version=v0.1.6
digest=$(official_digest "$version")
[[ $digest == sha256:b5cc8ad28f9a93e875bfe2e600cff5ede9fd14dc77c56cf7e8d98ea172dcc2a1 ]]
mirror="ghcr.1ms.run/creator2k/beesupport@$digest"
target="$repository:$version"
timeout() {
  [[ "$*" == "-k 10s 30m docker pull --platform linux/amd64 $mirror" ]] || return 9
  attempted+=("$8")
  return "$mirror_status"
}
cached="$mirror" attempted=() tagged=""
pull_image "$version"
[[ ${#attempted[@]} == 0 && "$tagged" == "$mirror $target" ]]
cached="" mirror_status=0
pull_image "$version"
[[ ${#attempted[@]} == 1 && "$tagged" == "$mirror $target" ]]
mirror_status=124 update_diagnostics="" tagged=""
if pull_image "$version"; then exit 1; fi
[[ -z "$tagged" && $update_diagnostics == ghcr:timeout:124:* ]]
[[ $(base64 -d <<< "${update_diagnostics##*:}") == "ghcr.1ms.run: " ]]

# For a new release only the small descriptor is resolved at the official source.
fixture_digest=$digest
timeout() {
  if [[ "$1" == 30s ]]; then
    [[ "$*" == "30s docker manifest inspect --verbose $repository:v0.1.7" ]] || return 1
    printf '%s\n' '{"Descriptor": {' "\"digest\": \"$fixture_digest\"," '"platform": {' '"architecture": "amd64",' '"os": "linux"}}}'
    return
  fi
  [[ "$*" == "-k 10s 30m docker pull --platform linux/amd64 $mirror" ]]
}
tagged=""
pull_image v0.1.7
[[ "$tagged" == "$mirror $repository:v0.1.7" ]]

# Releases mode must verify the expected bytes before invoking docker load.
image_source=release
bad_hash=false loaded=false
curl() {
  local output=""
  while [[ $# -gt 1 ]]; do
    if [[ $1 == -o ]]; then output=$2; shift 2; else shift; fi
  done
  if [[ $output == *.sha256 ]]; then
    if [[ $bad_hash == true ]]; then printf '%064d  archive\n' 0 > "$output"
    else printf fixture | sha256sum > "$output"; fi
  else printf fixture > "$output"; fi
}
docker() {
  [[ "$1" == load && "$2" == -i && "$(cat "$3")" == fixture ]] || return 1
  loaded=true
}
pull_image v0.1.6
[[ $loaded == true ]]
bad_hash=true loaded=false update_diagnostics=
if pull_image v0.1.6; then exit 1; fi
[[ $loaded == false && $update_diagnostics == checksum:checksum:65 ]]

# Free mode picks a working fast route, verifies bytes and recovers from a bad mirror.
image_source=free
expected_hash=$(printf fixture | sha256sum | cut -d' ' -f1)
[[ $(official_archive_sha v0.1.6 unused unused) == d31155936b898ecfde57088cab99dda0becc3112c35c6898b085212e4887b3bd ]]
curl() {
  local url="${!#}" output="" sampling=false
  if [[ $url == https://api.github.com/* ]]; then
    printf '{"tag_name":"v0.1.7","draft":false,"prerelease":false,"assets":[{"name":"beesupport-v0.1.7-linux-amd64.tar.gz","digest":"sha256:%s"}]}' "$expected_hash"
    return
  fi
  while (( $# > 1 )); do
    case "$1" in
      -o) output=$2; shift 2 ;;
      --range) sampling=true; shift 2 ;;
      *) shift ;;
    esac
  done
  if [[ $sampling == true ]]; then
    if [[ $url == https://gh-proxy.org/* ]]; then echo '206 262144 1000000'; else echo '206 262144 100000'; fi
  elif [[ $url == https://gh-proxy.org/* || $all_bad == true ]]; then
    printf corrupt > "$output"
  else
    printf fixture > "$output"
  fi
}
all_bad=false loaded=false update_diagnostics=
pull_image v0.1.7
[[ $loaded == true && $update_diagnostics == checksum:checksum:65:* ]]
all_bad=true loaded=false
if pull_image v0.1.7; then exit 1; fi
[[ $loaded == false ]]
