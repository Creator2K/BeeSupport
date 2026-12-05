#!/usr/bin/env bash
set -euo pipefail
umask 077

repository=ghcr.io/creator2k/beesupport
bootstrap_version=v0.1.3
# The official bootstrap image can be verified without contacting GHCR.
bootstrap_digest=sha256:6657a70c71279a83a81806fbf709ee9a344e002dd549c1a7b0f6898ca8e90aee
# Docker archives preserve the image ID (official manifest's config digest).
v016_image_id=sha256:818e83121582a891e7ad502b992430b193b2a83e48f9c72a71e08ed6864d1b71
v014_image_id=sha256:533b7a114c68b65bd156d2128741bf925ef6bfd13f5d0d4412aaba43a6fde64d
image_source=${BEESUPPORT_IMAGE_SOURCE:-release}
version_pattern='^v(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$'
runner=/usr/local/libexec/beesupport-online-updater
result_file=.beesupport-update-result
update_error=
update_diagnostics=
active_job=
report_stages=true

lock_project() {
  local mode=$1 path owner permissions lock_file wait_seconds=0 status
  [[ -f .env && ! -L .env ]] || { echo 'A regular .env file is required.' >&2; exit 1; }
  for path in . .env compose.y{a,}ml docker-compose.y{a,}ml {compose,docker-compose}.override.y{a,}ml; do
    [[ -e $path || -L $path ]] || continue
    read -r owner permissions < <(stat -c '%u %a' -- "$path")
    if [[ -L $path || $owner != 0 ]] || (( (8#$permissions & 022) != 0 )); then
      echo "The updater requires $path to be controlled by root." >&2
      exit 1
    fi
  done
  project_id=$(pwd -P | sha256sum | cut -c1-12)
  lock_file="/run/lock/beesupport-update-$project_id.lock"
  exec 9>"$lock_file"
  if [[ "$mode" == install ]]; then wait_seconds=5; fi
  flock -E 75 -w "$wait_seconds" 9 || {
    status=$?
    if [[ "$status" == 75 ]]; then
      if [[ "$mode" == run ]]; then exit 0; fi
      echo 'BeeSupport installation could not get the lock. Another updater or image pull may still be running.' >&2
      printf 'Check the lock holder: lslocks --notruncate -o PID,COMMAND,PATH | grep -F -- %s\n' "$lock_file" >&2
    else
      echo "Could not lock the BeeSupport deployment: $lock_file" >&2
    fi
    exit "$status"
  }
}

require_app_service() {
  local services
  if ! services=$(docker compose config --services); then
    echo 'Could not read the Compose configuration.' >&2
    return 1
  fi
  if ! grep -qx app <<< "$services"; then
    echo 'Compose has no app service in this directory.' >&2
    return 1
  fi
}

app_container() {
  docker compose ps --status running -q app
}

control() {
  docker compose exec -T app node --import tsx scripts/online-update-control.ts "$@"
}

newer() {
  [[ "$1" != "$2" && $(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1) == "$1" ]]
}

# Keep one short error line, excluding credentials, signed URLs and terminal controls.
error_excerpt() {
  LC_ALL=C tail -c 16384 -- "$1" | tr '\r' '\n' | LC_ALL=C tr -cd '\12\40-\176' |
    awk -v prefix="${2:-}" 'NF && tolower($0) !~ /authorization|credential|password|passwd|secret|token|api[-_]key|cookie|bearer|basic [a-z0-9+\/]+=*/ { line=$0 }
      END { print prefix line }' |
    sed -E 's#https?://[^[:space:]]+#[URL]#g; s/[a-zA-Z0-9_+=-]{40,}/[...]/g' |
    cut -c1-320 | tr -d '\n' | base64 -w0
}
record_failure() {
  local stage=$1 cause=$2 code=$3
  update_diagnostics="${update_diagnostics:+$update_diagnostics,}$stage:$cause:$code${4:+:$4}"
}

run_step() {
  local stage=$1 output=$2
  shift 2
  local logfile captured="" rc=0 cause=failed
  if [[ -n "$active_job" && "$report_stages" == true ]]; then
    # Older app images accept finish but do not implement stage.
    control stage "$active_job" "$stage" >/dev/null 2>&1 || report_stages=false
  fi
  logfile=$(mktemp) || { record_failure "$stage" space 1; return 1; }
  if [[ -n "$output" ]]; then
    captured=$("$@" 2>"$logfile") || rc=$?
    printf -v "$output" '%s' "$captured"
  else
    "$@" >"$logfile" 2>&1 || rc=$?
  fi
  cat "$logfile" >&2
  if (( rc != 0 )); then
    if [[ $rc == 124 || $rc == 137 ]]; then cause=timeout
    elif grep -Eqi 'no space left|disk quota' "$logfile"; then cause=space
    elif grep -Eqi 'could not resolve|no such host|temporary failure in name resolution' "$logfile"; then cause=dns
    elif grep -Eqi 'x509|certificate (verify|verification)|unknown authority' "$logfile"; then cause=tls
    elif grep -Eqi '(^|[^0-9])502([^0-9]|$)|bad gateway' "$logfile"; then cause=http502
    elif grep -Eqi '(^|[^0-9])503([^0-9]|$)' "$logfile"; then cause=http503
    elif grep -Eqi '(^|[^0-9])504([^0-9]|$)' "$logfile"; then cause=http504
    elif grep -Eqi 'too many requests|429|toomanyrequests' "$logfile"; then cause=limited
    elif grep -Eqi 'unauthorized|denied|forbidden|401|403' "$logfile"; then cause=denied
    elif grep -Eqi 'timeout|timed out|deadline exceeded' "$logfile"; then cause=timeout
    elif grep -Eqi 'manifest unknown|not found|404|no matching manifest' "$logfile"; then cause=missing
    elif grep -Eqi 'connection (refused|reset)|network is unreachable|unexpected EOF' "$logfile"; then cause=network
    elif grep -Eqi 'unhealthy|healthcheck' "$logfile"; then cause=unhealthy
    elif [[ $stage == manifest && $rc == 65 ]]; then cause=invalid
    elif [[ $stage == checksum && $rc == 65 ]]; then cause=checksum
    fi
    local prefix=""
    if [[ "$image_source" == 1ms && "$stage" == ghcr ]]; then prefix="ghcr.1ms.run: "; fi
    if [[ -n ${archive_host:-} ]]; then prefix="$archive_host: "; fi
    record_failure "$stage" "$cause" "$rc" "$(error_excerpt "$logfile" "$prefix")"
  fi
  rm -f -- "$logfile"
  return "$rc"
}

# Report after the application starts, including after a separate recovery.
report_result() {
  local id result diagnostics
  IFS=$'\t' read -r id result diagnostics < "$result_file"
  [[ $id =~ ^[a-f0-9-]{36}$ && $result =~ ^(success|superseded|download|startup|pin|rollback)$ ]]
  control finish "$id" "$result" "${diagnostics:-}" || return 1
  rm -f -- "$result_file"
}

pin_image() {
  local image=$1 temporary
  temporary=$(mktemp ./.env.beesupport.XXXXXX) || return 1
  if awk '!/^([[:blank:]]*export[[:blank:]]+)?[[:blank:]]*APP_IMAGE[[:blank:]]*=/' .env > "$temporary" &&
    printf '\nAPP_IMAGE=%s\n' "$image" >> "$temporary" &&
    mv -f -- "$temporary" .env; then
    return 0
  fi
  rm -f -- "$temporary"
  return 1
}

start_app() {
  APP_IMAGE="$1" docker compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 app
}

migrations() {
  docker run --rm --network none --entrypoint sh "$1" -ec '
    set -o pipefail
    find prisma/migrations -type f | LC_ALL=C sort | xargs sha256sum | sha256sum
  '
}

official_digest() {
  if [[ "$1" == "$bootstrap_version" ]]; then
    printf '%s\n' "$bootstrap_digest"
    return
  fi
  # Single-platform manifest published by the official v0.1.4 image workflow.
  if [[ "$1" == v0.1.4 ]]; then
    printf '%s\n' 'sha256:c0515b7b824833551e3570c587c118f57f147f773647df73dfa8e4027aaf71cc'
    return
  fi
  if [[ "$1" == v0.1.6 ]]; then
    printf '%s\n' 'sha256:b5cc8ad28f9a93e875bfe2e600cff5ede9fd14dc77c56cf7e8d98ea172dcc2a1'
    return
  fi
  local manifest
  manifest=$(timeout 30s docker manifest inspect --verbose "$repository:$1") || return $?

    awk '
      /"Descriptor"[[:space:]]*:/ { descriptor = 1; digest = ""; linux = amd64 = 0 }
      descriptor && /"digest"[[:space:]]*:/ && !digest {
        if (match($0, /sha256:[0-9a-f]+/)) digest = substr($0, RSTART, RLENGTH)
      }
      descriptor && /"os"[[:space:]]*:[[:space:]]*"linux"/ { linux = 1 }
      descriptor && /"architecture"[[:space:]]*:[[:space:]]*"amd64"/ { amd64 = 1 }
      descriptor && linux && amd64 && length(digest) == 71 && !selected {
        selected = digest
      }
      END { if (selected) print selected; else exit 1 }
    ' <<< "$manifest" || return 65
}

verify_archive() {
  local directory=$1 filename=$2 expected actual
  read -r expected _ < "$directory/$filename.sha256" || return 65
  [[ $expected =~ ^[a-f0-9]{64}$ ]] || return 65
  actual=$(sha256sum "$directory/$filename") || return 1
  [[ ${actual:0:64} == "$expected" ]] || return 65
}

pull_release_archive() {
  local version=$1 directory filename="beesupport-$1-linux-amd64.tar.gz" rc=0
  local base="https://github.com/Creator2K/BeeSupport/releases/download/$version"
  local -a download=(curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' --connect-timeout 15)
  directory=$(mktemp -d) || { record_failure asset space 1; return 1; }
  if [[ "$image_source" == free ]]; then
    download_free_archive "$version" "$directory" "$filename" "$base" || rc=$?
    rm -f -- "$directory"/*.speed
  else
    run_step asset "" "${download[@]}" --max-time 45 -o "$directory/$filename.sha256" "$base/$filename.sha256" &&
      run_step asset "" "${download[@]}" --max-time 1500 -o "$directory/$filename" "$base/$filename" &&
      run_step checksum "" verify_archive "$directory" "$filename" &&
      run_step load "" docker load -i "$directory/$filename" || rc=$?
  fi
  rm -f -- "$directory/$filename" "$directory/$filename.sha256"
  rmdir -- "$directory"
  return "$rc"
}

official_archive_sha() {
  local version=$1 filename=$2 base=$3
  if [[ "$version" == v0.1.6 ]]; then
    printf '%s\n' 'd31155936b898ecfde57088cab99dda0becc3112c35c6898b085212e4887b3bd'
    return
  fi
  # Use the official API's per-asset digest even when release asset redirects stall.
  if command -v python3 >/dev/null && curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 20 \
    "https://api.github.com/repos/Creator2K/BeeSupport/releases/tags/$version" |
    python3 -c '
import json, re, sys
release = json.load(sys.stdin)
if release.get("tag_name") != sys.argv[2] or release["draft"] or release["prerelease"]:
    sys.exit(1)
for asset in release["assets"]:
    digest = asset.get("digest") or ""
    if asset["name"] == sys.argv[1] and re.fullmatch("sha256:[0-9a-f]{64}", digest):
        print(digest[7:])
        sys.exit(0)
sys.exit(1)' "$filename" "$version"; then
    return
  fi
  curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 45 "$base/$filename.sha256" | awk 'NR == 1 {print $1}'
}

# A source qualifies by delivering a complete sample of this exact release.
probe_archive_speed() {
  local host=$1 url=$2 stats
  stats=$(LC_ALL=C curl -qfsSL --proto '=https' --proto-redir '=https' --connect-timeout 5 --max-time 18 \
    --range 0-262143 --max-filesize 262144 -o /dev/null -w '%{http_code} %{size_download} %{speed_download}' \
    "https://$host/$url") || return 1
  if [[ "$stats" =~ ^206[[:space:]]262144[[:space:]]([0-9]+)$ ]]; then
    printf '%s %s\n' "${BASH_REMATCH[1]}" "$host"
  fi
}

download_free_archive() {
  local version=$1 directory=$2 filename=$3 base=$4 expected host speed budget
  local url="$base/$filename" deadline=$((SECONDS + 1620))
  local -a mirrors=(gh-proxy.com gh-proxy.org)
  if ! run_step checksum expected official_archive_sha "$version" "$filename" "$base"; then return 1; fi
  [[ $expected =~ ^[a-f0-9]{64}$ ]] || { record_failure checksum checksum 65; return 1; }
  printf '%s  %s\n' "$expected" "$filename" > "$directory/$filename.sha256" || return 1
  for host in "${mirrors[@]}"; do
    probe_archive_speed "$host" "$url" > "$directory/$host.speed" &
  done
  wait
  local qualified=false archive_host=""
  while read -r speed host; do
    qualified=true
    archive_host=$host
    budget=$((deadline - SECONDS))
    (( budget > 0 )) || break
    if (( budget > 1080 )); then budget=1080; fi
    echo "Downloading $filename via $host (sample: $speed bytes/s)."
    if run_step asset "" curl -qfLsS --proto '=https' --proto-redir '=https' --connect-timeout 10 \
      --max-time "$budget" --speed-limit 32768 --speed-time 45 --max-filesize 2147483648 \
      -o "$directory/$filename" "https://$host/$url" &&
      run_step checksum "" verify_archive "$directory" "$filename"; then
      run_step load "" docker load -i "$directory/$filename"
      return
    fi
    echo "$host failed to deliver a verified archive." >&2
  done < <(LC_ALL=C sort -rn "$directory"/*.speed)
  if [[ $qualified == false ]]; then
    echo 'Free download sources did not return the requested release sample.' >&2
    record_failure asset network 1
  fi
  return 1
}

pull_image() {
  local version=$1 image="$repository:$1" digest mirror_image official_image source status
  if [[ "$version" == v0.1.4 ]] && docker image inspect "$v014_image_id" >/dev/null 2>&1; then
    echo "Using verified local BeeSupport $version image ($v014_image_id)."
    run_step tag "" docker tag "$v014_image_id" "$image"
    return
  fi
  if [[ "$image_source" == free && "$version" == v0.1.6 ]] &&
    docker image inspect "$v016_image_id" >/dev/null 2>&1; then
    run_step tag "" docker tag "$v016_image_id" "$image"
    return
  fi
  if [[ ( "$image_source" == release || "$image_source" == free ) && "$version" != "$bootstrap_version" ]]; then
    pull_release_archive "$version"
    return
  fi
  if [[ "$image_source" != nju && "$image_source" != 1ms ]]; then
    run_step ghcr "" timeout 25m env APP_IMAGE="$image" docker compose pull app
    return
  fi
  if ! run_step manifest digest official_digest "$version"; then
    echo "Could not verify the official BeeSupport $version digest." >&2
    return 1
  fi
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { record_failure manifest invalid 65; return 1; }
  mirror_image="ghcr.nju.edu.cn/creator2k/beesupport@$digest"
  if [[ "$image_source" == 1ms ]]; then mirror_image="ghcr.1ms.run/creator2k/beesupport@$digest"; fi
  official_image="$repository@$digest"
  for source in "$mirror_image" "$official_image"; do
    if docker image inspect "$source" >/dev/null 2>&1; then
      echo "Using already downloaded BeeSupport $version ($source)."
      run_step tag "" docker tag "$source" "$image"
      return
    fi
  done

  if [[ "$image_source" == 1ms ]]; then
    echo "Pulling BeeSupport $version via ghcr.1ms.run by verified digest (30 minute limit)."
    run_step ghcr "" timeout -k 10s 30m docker pull --platform linux/amd64 "$mirror_image" || return $?
    run_step tag "" docker tag "$mirror_image" "$image"
    return
  fi

  # Reserve time for GHCR and app startup inside the 40-minute systemd deadline.
  echo "Pulling BeeSupport $version via the Nanjing University mirror (10 minute limit)."
  if run_step nju "" timeout -k 10s 10m docker pull --platform linux/amd64 "$mirror_image"; then
    run_step tag "" docker tag "$mirror_image" "$image"
    return
  else
    status=$?
  fi
  echo "Mirror pull exited with status $status. Trying official GHCR with the same digest (18 minute limit)." >&2
  if run_step ghcr "" timeout -k 10s 18m docker pull --platform linux/amd64 "$official_image"; then
    run_step tag "" docker tag "$official_image" "$image"
    return
  else
    status=$?
  fi
  echo "Official GHCR pull exited with status $status. Could not download $version." >&2
  return 1
}

replace_app() {
  local version=$1 image="$repository:$1" container previous target builds
  [[ $version =~ $version_pattern ]] || return 1
  run_step current container app_container || return 1
  previous=
  if [[ -n "$container" ]]; then
    run_step current previous docker inspect -f '{{.Image}}' "$container" || return 1
  fi
  update_error=download
  pull_image "$version" || return 1
  run_step inspect target docker image inspect -f '{{.Id}}' "$image" || return 1
  run_step version builds docker image inspect -f '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$image" || return 1
  [[ $builds == "$version" ]] || { record_failure version mismatch 1; return 1; }

  if [[ "$previous" == "$target" ]]; then
    update_error=pin
    run_step pin "" pin_image "$image"
    return
  fi

  update_error=startup
  if run_step startup "" start_app "$image"; then
    if run_step pin "" pin_image "$image"; then return 0; fi
    update_error=pin
  fi

  if [[ -n "$previous" ]]; then
    local before after
    if run_step rollback before migrations "$previous" && run_step rollback after migrations "$image"; then
      if [[ -n "$before" && "$before" == "$after" ]]; then
        if run_step rollback "" start_app "$previous"; then return 1; fi
      else
        record_failure rollback migrations 1
      fi
    fi
  fi
  update_error=rollback
  return 1
}

run_update() {
  local container claim id target current extra result temporary
  lock_project run
  container=$(app_container)
  [[ -n "$container" ]] || exit 0
  if [[ -f "$result_file" ]]; then report_result; fi
  claim=$(control claim)
  [[ -n "$claim" ]] || exit 0
  IFS=$'\t' read -r id target current extra <<< "$claim"
  [[ $id =~ ^[a-f0-9-]{36}$ && $target =~ $version_pattern &&
    $current =~ $version_pattern && -z $extra ]] || {
    echo 'Invalid BeeSupport update request.' >&2
    exit 1
  }
  active_job=$id
  result=success
  update_error=download
  if newer "$current" "$target"; then
    result=superseded
  elif ! replace_app "$target"; then
    result="$update_error"
  fi
  temporary=$(mktemp ./.beesupport-result.XXXXXX)
  printf '%s\t%s\t%s\n' "$id" "$result" "$update_diagnostics" > "$temporary"
  mv -f -- "$temporary" "$result_file"
  report_result
  if [[ "$result" != success ]]; then
    echo "BeeSupport update to $target failed ($result)." >&2
    exit 1
  fi
}

install_runner() {
  [[ $EUID == 0 ]] || { echo 'Run install as root.' >&2; exit 1; }
  local project unit container current script_path
  script_path=$(realpath -- "$0")
  cd -- "$1"
  project=$(pwd -P)
  [[ $project =~ ^/[A-Za-z0-9._/-]+$ ]] || {
    echo 'The Compose directory path contains unsupported characters.' >&2
    exit 1
  }
  printf 'Installing the BeeSupport updater for %s using image source %s.\n' "$project" "$image_source"
  lock_project install
  require_app_service
  container=$(app_container)
  current=
  if [[ -n "$container" ]]; then
    current=$(docker inspect -f '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$container")
  fi
  if [[ ! $current =~ $version_pattern ]] || newer "$bootstrap_version" "$current"; then
    if ! replace_app "$bootstrap_version"; then
      echo "BeeSupport bootstrap failed ($update_error)" >&2
      exit 1
    fi
  fi
  if ! current=$(control version); then
    echo 'Could not read the version from the running app container.' >&2
    exit 1
  fi
  printf 'Running BeeSupport version: %s\n' "$current"

  unit="beesupport-update-$project_id"
  install -d -m 0755 /usr/local/libexec
  if [[ "$script_path" != "$runner" ]]; then
    install -m 0755 -- "$script_path" "$runner"
  fi
  cat > "/etc/systemd/system/$unit.service" <<EOF
[Unit]
Description=BeeSupport online updater
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=$project
Environment=BEESUPPORT_IMAGE_SOURCE=$image_source
ExecStart=$runner run
TimeoutStartSec=40min
EOF
  cat > "/etc/systemd/system/$unit.timer" <<EOF
[Unit]
Description=Check for BeeSupport update requests

[Timer]
OnBootSec=15s
OnUnitInactiveSec=20s
AccuracySec=1s

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now "$unit.timer"
  systemctl start --no-block "$unit.service"
  echo "BeeSupport updater ready. Logs: journalctl -u $unit.service"
}

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi
unset APP_IMAGE
if [[ "${1:-}" == install && -n "${3:-}" ]]; then image_source=$3; fi
case "$image_source" in
  github|nju|release|1ms|free) ;;
  *) echo 'Image source must be release, github, nju, 1ms or free.' >&2; exit 2 ;;
esac
case "${1:-}" in
  install) install_runner "${2:?Provide the existing Compose directory path}" ;;
  run) run_update ;;
  *) echo "Usage: bash $0 install /path/to/beesupport [release|github|nju|1ms|free]" >&2; exit 2 ;;
esac
