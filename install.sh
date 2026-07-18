#!/usr/bin/env bash

set -Eeuo pipefail

readonly WOX_REPOSITORY="${WOX_REPOSITORY:-nick1udwig/wox}"
readonly WOX_REF="${WOX_REF:-master}"
readonly WOX_NODE_CHANNEL="${WOX_NODE_CHANNEL:-latest-v22.x}"
readonly WOX_PNPM_VERSION="${WOX_PNPM_VERSION:-10.29.3}"
readonly WOX_PORT="${WOX_PORT:-3000}"

workspace=""
runtime_dir=""
source_dir=""
install_mode=""
service_scope="none"
user_service_requested=false
install_root=""
config_file=""
data_dir=""
bin_dir=""
systemd_user_dir=""

say() {
  printf '\n\033[1;34m==>\033[0m %s\n' "$*"
}

warn() {
  printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2
}

die() {
  printf '\033[1;31merror:\033[0m %s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [[ -n "$workspace" && -d "$workspace" ]]; then
    rm -rf -- "$workspace"
  fi
}
trap cleanup EXIT

has_tty() {
  [[ -r /dev/tty && -w /dev/tty ]]
}

confirm() {
  local prompt="$1"
  local default_answer="${2:-yes}"
  local answer=""

  if [[ "${WOX_NONINTERACTIVE:-0}" == "1" ]] || ! has_tty; then
    [[ "$default_answer" == "yes" ]]
    return
  fi

  if [[ "$default_answer" == "yes" ]]; then
    printf '%s [Y/n] ' "$prompt" >/dev/tty
  else
    printf '%s [y/N] ' "$prompt" >/dev/tty
  fi
  IFS= read -r answer </dev/tty || true
  case "$answer" in
    y|Y|yes|YES|Yes) return 0 ;;
    n|N|no|NO|No) return 1 ;;
    '') [[ "$default_answer" == "yes" ]] ;;
    *) warn "Please answer yes or no."; confirm "$prompt" "$default_answer" ;;
  esac
}

need_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command '$1' was not found"
}

as_root() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
    return
  fi
  command -v sudo >/dev/null 2>&1 || die "this system-wide install requires root or pre-authorized sudo"
  sudo -n -- "$@"
}

can_run_as_root_without_prompt() {
  [[ "$(id -u)" -eq 0 ]] || {
    command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1
  }
}

choose_install_mode() {
  case "${WOX_INSTALL_MODE:-}" in
    systemd|user)
      install_mode="$WOX_INSTALL_MODE"
      ;;
    '')
      if [[ "$(id -u)" -eq 0 ]]; then
        install_mode="systemd"
      else
        install_mode="user"
      fi
      ;;
    *)
      die "WOX_INSTALL_MODE must be 'systemd' or 'user'"
      ;;
  esac

  if [[ "$install_mode" == "systemd" ]]; then
    if ! can_run_as_root_without_prompt; then
      warn "System-wide installation was requested, but root access is not already available."
      warn "Continuing with a user-local installation; the installer will not prompt for sudo."
      install_mode="user"
    fi
  fi

  if [[ "$install_mode" == "systemd" ]]; then
    for command_name in getent useradd runuser systemctl tee; do
      need_command "$command_name"
    done
    install_root="/opt/wox"
    config_file="/etc/wox/wox.env"
    data_dir="/var/lib/wox"
    bin_dir="/usr/local/bin"
    service_scope="system"
  else
    if [[ "$(id -u)" -eq 0 && -z "${WOX_INSTALL_ROOT:-}" ]]; then
      die "run without sudo for a user-local install, or set WOX_INSTALL_ROOT explicitly"
    fi
    local data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
    local config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
    install_root="${WOX_INSTALL_ROOT:-$data_home/wox}"
    config_file="${WOX_CONFIG_FILE:-$config_home/wox/wox.env}"
    data_dir="${WOX_DATA_DIR:-$data_home/wox/data}"
    bin_dir="${WOX_BIN_DIR:-$HOME/.local/bin}"
  fi
}

choose_user_service() {
  [[ "$install_mode" == "user" ]] || return 0

  local preference="${WOX_USER_SERVICE:-auto}"
  case "$preference" in
    yes|1|true)
      ;;
    no|0|false)
      return 0
      ;;
    auto)
      ;;
    *)
      die "WOX_USER_SERVICE must be 'auto', 'yes', or 'no'"
      ;;
  esac

  if ! command -v systemctl >/dev/null 2>&1 || [[ ! -d /run/systemd/system ]]; then
    warn "systemd is not running; continuing with a foreground user install."
    return 0
  fi

  if [[ "$preference" == "auto" ]] && \
    ! confirm "Set up wox as a systemd user service (no sudo required)?" yes; then
    return 0
  fi
  user_service_requested=true

  local config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
  systemd_user_dir="${WOX_SYSTEMD_USER_DIR:-$config_home/systemd/user}"
}

prepare_workspace() {
  workspace="$(mktemp -d "${TMPDIR:-/tmp}/wox-install.XXXXXXXX")"
  chmod 700 "$workspace"
  runtime_dir="$workspace/release/node"
  mkdir -p "$runtime_dir" "$workspace/release/app" "$workspace/release/bin"
}

node_architecture() {
  case "$(uname -m)" in
    x86_64|amd64) printf 'x64\n' ;;
    aarch64|arm64) printf 'arm64\n' ;;
    *) die "unsupported CPU architecture '$(uname -m)'; wox supports Linux x64 and arm64" ;;
  esac
}

install_node_runtime() {
  if [[ -n "${WOX_NODE_BINARY:-}" ]]; then
    [[ -x "$WOX_NODE_BINARY" ]] || die "WOX_NODE_BINARY is not executable"
    mkdir -p "$runtime_dir/bin"
    cp "$WOX_NODE_BINARY" "$runtime_dir/bin/node"
    chmod 755 "$runtime_dir/bin/node"
    return
  fi

  local architecture archive checksum
  architecture="$(node_architecture)"
  say "Downloading the bundled Node.js runtime"
  curl -fsSL "https://nodejs.org/dist/$WOX_NODE_CHANNEL/SHASUMS256.txt" -o "$workspace/SHASUMS256.txt"
  archive="$(awk -v suffix="linux-${architecture}.tar.gz" '$2 ~ suffix "$" { print $2; exit }' "$workspace/SHASUMS256.txt")"
  [[ -n "$archive" ]] || die "could not find a Node.js runtime for Linux $architecture"
  checksum="$(awk -v archive="$archive" '$2 == archive { print $1; exit }' "$workspace/SHASUMS256.txt")"
  [[ -n "$checksum" ]] || die "could not find the Node.js checksum for $archive"
  curl -fL "https://nodejs.org/dist/$WOX_NODE_CHANNEL/$archive" -o "$workspace/$archive"
  printf '%s  %s\n' "$checksum" "$archive" | (cd "$workspace" && sha256sum -c -)
  tar -xzf "$workspace/$archive" -C "$runtime_dir" --strip-components=1

  local major minor
  major="$($runtime_dir/bin/node -p 'process.versions.node.split(".")[0]')"
  minor="$($runtime_dir/bin/node -p 'process.versions.node.split(".")[1]')"
  if (( major < 20 || (major == 20 && minor < 19) )); then
    die "downloaded Node.js is too old; wox requires Node 20.19 or newer"
  fi
}

fetch_source() {
  if [[ -n "${WOX_SOURCE_DIR:-}" ]]; then
    source_dir="$(cd "$WOX_SOURCE_DIR" && pwd -P)"
    [[ -r "$source_dir/pnpm-lock.yaml" ]] || die "WOX_SOURCE_DIR does not look like the wox repository"
    return
  fi

  say "Downloading wox ($WOX_REPOSITORY@$WOX_REF)"
  mkdir -p "$workspace/source"
  curl -fL "https://codeload.github.com/$WOX_REPOSITORY/tar.gz/$WOX_REF" -o "$workspace/wox.tar.gz"
  tar -xzf "$workspace/wox.tar.gz" -C "$workspace/source" --strip-components=1
  source_dir="$workspace/source"
  [[ -r "$source_dir/pnpm-lock.yaml" ]] || die "the downloaded archive is not a wox source tree"
}

build_release() {
  say "Building wox"
  local pnpm_bin
  if [[ -n "${WOX_PNPM_BINARY:-}" ]]; then
    pnpm_bin="$WOX_PNPM_BINARY"
  elif [[ -n "${WOX_NODE_BINARY:-}" ]] && command -v pnpm >/dev/null 2>&1; then
    pnpm_bin="$(command -v pnpm)"
  else
    export COREPACK_HOME="$workspace/corepack"
    "$runtime_dir/bin/corepack" enable --install-directory "$runtime_dir/bin"
    "$runtime_dir/bin/corepack" prepare "pnpm@$WOX_PNPM_VERSION" --activate
    pnpm_bin="$runtime_dir/bin/pnpm"
  fi
  [[ -x "$pnpm_bin" ]] || die "pnpm could not be prepared"

  (
    cd "$source_dir"
    export PATH="$runtime_dir/bin:$PATH"
    export CI=1
    "$pnpm_bin" install --frozen-lockfile
    "$pnpm_bin" build
    "$pnpm_bin" --offline --filter @wox/api deploy --prod --legacy "$workspace/release/app"
  )
  mkdir -p "$workspace/release/app/apps/web"
  cp -a "$source_dir/apps/web/dist" "$workspace/release/app/apps/web/dist"
  cp -a "$source_dir/migrations" "$workspace/release/app/migrations"
  cp "$source_dir/scripts/wox" "$workspace/release/bin/wox"
  chmod 755 "$workspace/release/bin/wox"
  chmod -R go-w "$workspace/release"
}

make_config() {
  local public_origin token_key generated_config
  public_origin="${WOX_PUBLIC_ORIGIN:-http://$(hostname -s):$WOX_PORT}"
  public_origin="$($runtime_dir/bin/node -e '
    const url = new URL(process.argv[1]);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      process.exit(1);
    }
    process.stdout.write(url.origin);
  ' "$public_origin")" || die "WOX_PUBLIC_ORIGIN must be an HTTP(S) origin without a path, query, or credentials"
  token_key="$($runtime_dir/bin/node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64"))')"
  generated_config="$workspace/wox.env"
  umask 077
  cat >"$generated_config" <<EOF
# Wox server
NODE_ENV=production
WOX_HOST=0.0.0.0
WOX_PORT=$WOX_PORT
WOX_DATABASE_PATH=$data_dir/wox.sqlite
WOX_PUBLIC_ORIGIN=$public_origin
WOX_SESSION_DAYS=7
WOX_TOKEN_KEY=$token_key

# X OAuth 2.0 application
WOX_X_MODE=real
X_CLIENT_ID=
X_CLIENT_SECRET=
X_REDIRECT_URI=$public_origin/api/x/connect/callback
EOF

  if [[ "$install_mode" == "systemd" ]]; then
    as_root install -d -m 0750 -o root -g wox "$(dirname "$config_file")"
    if as_root test -e "$config_file"; then
      warn "Preserving existing configuration at $config_file"
    else
      as_root install -m 0640 -o root -g wox "$generated_config" "$config_file"
    fi
  else
    install -d -m 0700 "$(dirname "$config_file")"
    if [[ -e "$config_file" ]]; then
      warn "Preserving existing configuration at $config_file"
    else
      install -m 0600 "$generated_config" "$config_file"
    fi
  fi
}

install_release() {
  local release_id release_target temporary_link
  release_id="$(date -u +%Y%m%d%H%M%S)-$$"
  release_target="$install_root/releases/$release_id"
  temporary_link="$install_root/.current-$release_id"

  say "Installing wox to $install_root"
  if [[ "$install_mode" == "systemd" ]]; then
    if ! getent passwd wox >/dev/null 2>&1; then
      local nologin_shell="/usr/sbin/nologin"
      [[ -x "$nologin_shell" ]] || nologin_shell="/sbin/nologin"
      [[ -x "$nologin_shell" ]] || die "could not find a nologin shell for the wox service user"
      if getent group wox >/dev/null 2>&1; then
        as_root useradd --system --gid wox --home-dir "$data_dir" --create-home --shell "$nologin_shell" wox
      else
        as_root useradd --system --user-group --home-dir "$data_dir" --create-home --shell "$nologin_shell" wox
      fi
    elif ! getent group wox >/dev/null 2>&1; then
      die "user 'wox' already exists without a matching 'wox' group"
    fi
    as_root install -d -m 0755 -o root -g root "$install_root" "$install_root/releases" "$bin_dir"
    as_root install -d -m 0700 -o wox -g wox "$data_dir" "$data_dir/backups"
    as_root cp -a "$workspace/release" "$release_target"
    as_root chown -R root:root "$release_target"
    printf 'systemd\n' | as_root tee "$install_root/install-mode" >/dev/null
    printf 'system\n' | as_root tee "$install_root/service-scope" >/dev/null
    printf '%s\n' "$config_file" | as_root tee "$install_root/config-path" >/dev/null
    printf '%s\n' "$data_dir" | as_root tee "$install_root/data-path" >/dev/null
    as_root chmod 0644 "$install_root/install-mode" "$install_root/service-scope" "$install_root/config-path" "$install_root/data-path"
    as_root ln -s "releases/$release_id" "$temporary_link"
    as_root mv -Tf "$temporary_link" "$install_root/current"
    as_root ln -sfn "$install_root/current/bin/wox" "$bin_dir/wox"
  else
    install -d -m 0755 "$install_root" "$install_root/releases" "$bin_dir"
    install -d -m 0700 "$data_dir" "$data_dir/backups"
    cp -a "$workspace/release" "$release_target"
    printf 'user\n' >"$install_root/install-mode"
    printf 'none\n' >"$install_root/service-scope"
    printf '%s\n' "$config_file" >"$install_root/config-path"
    printf '%s\n' "$data_dir" >"$install_root/data-path"
    chmod 0644 "$install_root/install-mode" "$install_root/service-scope" "$install_root/config-path" "$install_root/data-path"
    ln -s "releases/$release_id" "$temporary_link"
    mv -Tf "$temporary_link" "$install_root/current"
    ln -sfn "$install_root/current/bin/wox" "$bin_dir/wox"
  fi
}

install_systemd_units() {
  if [[ "$install_mode" == "systemd" ]]; then
    say "Registering the system-wide systemd service"
    as_root install -m 0644 "$source_dir/docker/wox.service" /etc/systemd/system/wox.service
    as_root install -m 0644 "$source_dir/docker/wox-backup.service" /etc/systemd/system/wox-backup.service
    as_root install -m 0644 "$source_dir/docker/wox-backup.timer" /etc/systemd/system/wox-backup.timer
    as_root systemctl daemon-reload
    as_root systemctl enable wox.service wox-backup.timer
    return 0
  fi

  [[ "$user_service_requested" == true ]] || return 0
  say "Installing systemd user units"
  install -d -m 0700 "$systemd_user_dir"

  local template rendered unit_name
  for unit_name in wox.service wox-backup.service wox-backup.timer; do
    case "$unit_name" in
      wox.service) template="$source_dir/docker/wox-user.service" ;;
      wox-backup.service) template="$source_dir/docker/wox-user-backup.service" ;;
      wox-backup.timer) template="$source_dir/docker/wox-backup.timer" ;;
    esac
    rendered="$workspace/$unit_name"
    "$runtime_dir/bin/node" -e '
      const fs = require("node:fs");
      const [template, output, command] = process.argv.slice(1);
      const source = fs.readFileSync(template, "utf8");
      fs.writeFileSync(output, source.replaceAll("@WOX_COMMAND@", JSON.stringify(command)));
    ' "$template" "$rendered" "$bin_dir/wox"
    install -m 0644 "$rendered" "$systemd_user_dir/$unit_name"
  done
}

setup_initial_pin() {
  local pin confirmation wox_command valid_pin
  if [[ "${WOX_SETUP_PIN:-yes}" == "no" ]]; then
    return 0
  fi
  if [[ "$install_mode" == "systemd" ]]; then
    as_root test ! -e "$data_dir/wox.sqlite" || return 0
  elif [[ -e "$data_dir/wox.sqlite" ]]; then
    return 0
  fi
  if ! has_tty; then
    warn "No terminal is available for PIN setup. Run '$bin_dir/wox setup-pin' after installation."
    return 0
  fi

  while true; do
    printf 'Choose a wox PIN (6+ digits) or passphrase (10+ characters): ' >/dev/tty
    IFS= read -r -s pin </dev/tty
    printf '\nConfirm it: ' >/dev/tty
    IFS= read -r -s confirmation </dev/tty
    printf '\n' >/dev/tty
    valid_pin=false
    if (( ${#pin} <= 128 )) && { [[ "$pin" =~ ^[0-9]{6,}$ ]] || (( ${#pin} >= 10 )); }; then
      valid_pin=true
    fi
    if [[ "$valid_pin" != true ]]; then
      warn "Use at least six digits or a passphrase of 10 to 128 characters."
    elif [[ "$pin" != "$confirmation" ]]; then
      warn "The PINs did not match."
    else
      break
    fi
  done

  wox_command="$bin_dir/wox"
  if [[ "$install_mode" == "systemd" ]]; then
    printf '%s\n%s\n' "$pin" "$pin" | as_root runuser -u wox -- "$wox_command" setup-pin
  else
    printf '%s\n%s\n' "$pin" "$pin" | "$wox_command" setup-pin
  fi
  unset pin confirmation
}

start_service() {
  if [[ "$install_mode" == "systemd" ]]; then
    say "Starting wox and its daily backup timer"
    as_root systemctl restart wox.service
    as_root systemctl start wox-backup.timer
    local attempt
    for attempt in {1..10}; do
      if as_root systemctl is-active --quiet wox.service; then
        return
      fi
      sleep 1
    done
    as_root journalctl -u wox.service -n 30 --no-pager || true
    die "wox.service did not start"
  fi

  [[ "$user_service_requested" == true ]] || return 0
  say "Enabling the systemd user service and daily backup timer"

  if ! systemctl --user daemon-reload; then
    warn "The systemd user manager is not available; wox remains installed for foreground use."
    warn "Run '$bin_dir/wox' to start it. No sudo access is needed."
    return 0
  fi
  if ! systemctl --user enable --now wox.service wox-backup.timer; then
    warn "The user service could not be enabled; wox remains installed for foreground use."
    warn "Run '$bin_dir/wox' to start it. No sudo access is needed."
    return 0
  fi

  service_scope="user"
  printf 'user\n' >"$install_root/service-scope"

  local attempt
  for attempt in {1..10}; do
    if systemctl --user is-active --quiet wox.service; then
      break
    fi
    sleep 1
  done
  if ! systemctl --user is-active --quiet wox.service; then
    journalctl --user -u wox.service -n 30 --no-pager || true
    warn "wox.service was enabled but is not running; inspect it with '$bin_dir/wox status'."
  fi

  if command -v loginctl >/dev/null 2>&1 && \
    [[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" == "no" ]]; then
    warn "This account does not have systemd lingering enabled."
    warn "The service starts at login; an administrator can make it run across logout/reboot with:"
    warn "  sudo loginctl enable-linger $(id -un)"
  fi
}

ensure_user_path() {
  [[ "$install_mode" == "user" ]] || return 0
  case ":$PATH:" in
    *":$bin_dir:"*) return 0 ;;
  esac
  local profile="$HOME/.profile"
  local path_line='export PATH="$HOME/.local/bin:$PATH"'
  if [[ "$bin_dir" == "$HOME/.local/bin" ]]; then
    if [[ ! -e "$profile" ]] || ! grep -Fqx "$path_line" "$profile"; then
      printf '\n# Added by the wox installer\n%s\n' "$path_line" >>"$profile"
    fi
    warn "$bin_dir was added to PATH in $profile; open a new shell before running 'wox'."
  else
    warn "$bin_dir is not currently in PATH. Add it before running 'wox'."
  fi
}

print_summary() {
  local public_origin callback
  public_origin="$(awk -F= '$1 == "WOX_PUBLIC_ORIGIN" { sub(/^[^=]*=/, ""); print; exit }' "$config_file" 2>/dev/null || true)"
  if [[ "$install_mode" == "systemd" && -z "$public_origin" ]]; then
    public_origin="$(as_root awk -F= '$1 == "WOX_PUBLIC_ORIGIN" { sub(/^[^=]*=/, ""); print; exit }' "$config_file")"
  fi
  callback="$public_origin/api/x/connect/callback"

  say "Wox is installed"
  if [[ "$service_scope" == "system" ]]; then
    printf 'Service:       systemctl status wox\n'
    printf 'Logs:          journalctl -u wox -f\n'
  elif [[ "$service_scope" == "user" ]]; then
    printf 'Service:       systemctl --user status wox\n'
    printf 'Logs:          journalctl --user -u wox -f\n'
  else
    printf 'Run:           %s/wox\n' "$bin_dir"
  fi
  printf 'Configuration: %s\n' "$config_file"
  printf 'Data:          %s\n' "$data_dir"
  printf 'Open:          %s\n' "$public_origin"
  printf 'OAuth callback:%s\n' " $callback"
  printf '\nAdd X_CLIENT_ID (and X_CLIENT_SECRET for a confidential client) to the config,\n'
  printf 'register the callback above in the X Developer Console, then restart wox.\n'
}

main() {
  [[ "$(uname -s)" == "Linux" ]] || die "the installer currently supports Linux only"
  for command_name in curl tar sha256sum awk grep hostname install readlink; do
    need_command "$command_name"
  done
  if command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then
    die "the installer requires a glibc-based Linux distribution; use the container deployment on musl/Alpine"
  fi
  choose_install_mode
  choose_user_service
  prepare_workspace
  install_node_runtime
  fetch_source
  build_release
  install_release
  make_config
  install_systemd_units
  setup_initial_pin
  start_service
  ensure_user_path
  print_summary
}

main "$@"
