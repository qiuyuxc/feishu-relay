#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

download() {
  curl --proto '=https' -fsSL --connect-timeout 8 --max-time "$1" --retry 2 "$2" -o "$3"
}

[[ $(uname -s) == Linux ]] || fail '一键安装适用于 Linux。其他平台请按 README 手动启动。'
command -v flock >/dev/null || fail '请先安装提供 flock 的 util-linux。'

install_dir=${FEISHU_RELAY_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/feishu-relay}
mkdir -p -- "$install_dir"
install_dir=$(cd -- "$install_dir" && pwd -P)
[[ $install_dir != *$'\n'* && $install_dir != *$'\r'* ]] || fail '安装路径不能包含换行。'
exec 9>"$install_dir/.install.lock"
flock -n 9 || fail '已有安装正在进行。'
temp_dir=$(mktemp -d "$install_dir/.install.XXXXXXXX")
trap 'rm -rf -- "$temp_dir"' EXIT

if [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} && -f $(dirname -- "${BASH_SOURCE[0]}")/server.js ]]; then
  source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
else
  mkdir "$temp_dir/source"
  download 20 https://codeload.github.com/qiuyuxc/feishu-relay/tar.gz/refs/heads/main "$temp_dir/source.tar.gz" || fail '无法从 GitHub 下载源码。'
  tar -xzf "$temp_dir/source.tar.gz" -C "$temp_dir/source" --strip-components=1
  source_dir="$temp_dir/source"
fi

usable_node() {
  [[ -n $1 && -x $1 ]] && "$1" -e 'if (Number(process.versions.node.split(".")[0]) < 24) process.exit(1); require("node:sqlite")' >/dev/null 2>&1
}

node_bin=$(command -v node || true)
if usable_node "$node_bin"; then
  node_bin=$("$node_bin" -p 'process.execPath')
elif usable_node "$install_dir/runtime/bin/node"; then
  node_bin="$install_dir/runtime/bin/node"
else
  case $(uname -m) in
    x86_64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail '此架构请先安装 Node.js 24 或更新版本。' ;;
  esac
  printf '正在安装 Node.js 24 (%s)…\n' "$arch"
  download 20 https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt "$temp_dir/node-checksums"
  read -r checksum archive < <(awk -v arch="$arch" '$2 ~ ("^node-v24\\.[0-9]+\\.[0-9]+-linux-" arch "\\.tar\\.gz$") { print $1, $2; exit }' "$temp_dir/node-checksums") || fail '未找到对应架构的 Node.js 下载。'
  version=${archive#node-}
  version=${version%-linux-"$arch".tar.gz}
  download 180 "https://nodejs.org/dist/$version/$archive" "$temp_dir/$archive"
  (cd "$temp_dir" && printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --status)
  mkdir "$temp_dir/runtime"
  tar -xzf "$temp_dir/$archive" -C "$temp_dir/runtime" --strip-components=1
  usable_node "$temp_dir/runtime/bin/node" || fail '下载的 Node.js 无法运行，请安装适合当前系统的 Node.js 24 或更新版本。'
  if [[ -e $install_dir/runtime ]]; then mv -T -- "$install_dir/runtime" "$temp_dir/previous-runtime"; fi
  mv -T -- "$temp_dir/runtime" "$install_dir/runtime"
  node_bin="$install_dir/runtime/bin/node"
fi

cd -- "$install_dir"
unset ADMIN_PASSWORD HOST PORT DATA_DIR PUBLIC_BASE_URL TRUSTED_PROXY_CIDRS
if [[ ! -e .env ]]; then
  "$node_bin" --input-type=module <<'NODE'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const values = {
  ADMIN_PASSWORD: randomBytes(24).toString('base64url'),
  HOST: process.env.FEISHU_RELAY_HOST || '127.0.0.1',
  PORT: process.env.FEISHU_RELAY_PORT || '8787',
  DATA_DIR: './data',
  PUBLIC_BASE_URL: process.env.FEISHU_RELAY_PUBLIC_URL || '',
  TRUSTED_PROXY_CIDRS: process.env.FEISHU_RELAY_TRUSTED_PROXIES || '',
}
if (Object.values(values).some(value => /["\r\n]/.test(value))) throw new Error('配置值不能包含引号或换行。')
writeFileSync('.env', Object.entries(values).map(([key, value]) => `${key}="${value}"\n`).join(''), { mode: 0o600, flag: 'wx' })
NODE
fi

probe_url=$("$node_bin" --env-file=.env --input-type=module <<'NODE'
let host = process.env.HOST || '127.0.0.1'
if (host === '0.0.0.0') host = '127.0.0.1'
if (host === '::') host = '::1'
if (host.includes(':')) host = `[${host}]`
const port = Number(process.env.PORT || '8787')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须在 1 到 65535 之间。')
console.log(new URL(`http://${host}:${port}`).origin)
NODE
)

app_link="$install_dir/app"
runner="$install_dir/start"
pid_file="$install_dir/service.pid"
log_file="$install_dir/service.log"
previous_app=''
if [[ -L $app_link ]]; then
  previous_app=$(readlink -- "$app_link")
elif [[ -e $app_link ]]; then
  fail "安装路径已有同名文件 $app_link，请用 FEISHU_RELAY_DIR 选择另一个目录。"
fi

mkdir -p releases
mkdir "$temp_dir/app"
cp -R -- "$source_dir/server.js" "$source_dir/package.json" "$source_dir/lib" "$source_dir/public" "$temp_dir/app/"
"$node_bin" --check "$temp_dir/app/server.js"
new_app="$install_dir/releases/${temp_dir##*/}"
mv -T -- "$temp_dir/app" "$new_app"

{
  printf '#!/usr/bin/env bash\nset -e\ncd -- %q\n' "$install_dir"
  printf 'unset ADMIN_PASSWORD HOST PORT DATA_DIR PUBLIC_BASE_URL TRUSTED_PROXY_CIDRS\n'
  printf 'exec %q --preserve-symlinks-main %q\n' "$node_bin" "$app_link/server.js"
} > "$temp_dir/start"
chmod 700 "$temp_dir/start"
mv -Tf -- "$temp_dir/start" "$runner"

controller=()
if command -v systemctl >/dev/null; then
  if (( EUID == 0 )) && systemctl show-environment >/dev/null 2>&1; then
    controller=(systemctl)
    unit_dir=/etc/systemd/system
    target=multi-user.target
  elif systemctl --user show-environment >/dev/null 2>&1; then
    controller=(systemctl --user)
    unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
    target=default.target
  fi
fi

if ((${#controller[@]})); then
  unit_hash=$(printf '%s' "$install_dir" | sha256sum)
  unit="feishu-relay-${unit_hash:0:12}.service"
  mkdir -p -- "$unit_dir"
  escaped=${runner//\\/\\\\}
  escaped=${escaped//\"/\\\"}
  escaped=${escaped//%/%%}
  cat > "$temp_dir/unit" <<UNIT
[Unit]
Description=Feishu webhook relay
After=network.target

[Service]
ExecStart=:"$escaped"
Restart=on-failure
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=$target
UNIT
  install -m 644 "$temp_dir/unit" "$unit_dir/$unit"
  "${controller[@]}" daemon-reload
fi

background_active() {
  [[ -f $pid_file ]] && read -r service_pid < "$pid_file" && [[ $service_pid =~ ^[1-9][0-9]*$ ]] &&
    [[ $(readlink -f "/proc/$service_pid/cwd" 2>/dev/null) == "$install_dir" ]] &&
    grep -zFxq -- "$app_link/server.js" "/proc/$service_pid/cmdline" 2>/dev/null
}

stop_background() {
  if background_active; then
    kill -TERM "$service_pid" || return 1
    for ((attempt = 0; attempt < 100; attempt++)); do
      background_active || break
      sleep .1
    done
    if background_active; then return 1; fi
  fi
  rm -f -- "$pid_file"
}

select_app() {
  ln -s -- "$1" "$temp_dir/app-link" && mv -Tf -- "$temp_dir/app-link" "$app_link"
}

start_service() {
  if ((${#controller[@]})); then
    "${controller[@]}" restart "$unit"
  else
    nohup "$runner" >> "$log_file" 2>&1 </dev/null 9>&- &
    printf '%s\n' "$!" > "$pid_file"
  fi
}

healthy() {
  "$node_bin" --input-type=module - "$probe_url" <<'NODE'
const url = process.argv[2]
for (let attempt = 0; attempt < 20; attempt++) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(500) })
    if (response.ok && (await response.text()).includes('id="relay-list"')) process.exit(0)
  } catch {}
  await new Promise(resolve => setTimeout(resolve, 200))
}
process.exit(1)
NODE
  local status=$?
  (( status == 0 )) || return "$status"
  if ((${#controller[@]})); then
    "${controller[@]}" is-active --quiet "$unit"
  else
    background_active
  fi
}

stop_background || fail "现有服务未退出，请查看 $log_file。"
select_app "$new_app"
if ! start_service || ! healthy; then
  if ((${#controller[@]})); then "${controller[@]}" stop "$unit" || true; else stop_background || true; fi
  if [[ -n $previous_app && -d $previous_app ]]; then
    select_app "$previous_app"
    if start_service && healthy; then printf '已恢复上一版本。\n' >&2; fi
  else
    rm -f -- "$app_link"
  fi
  if ((${#controller[@]})); then
    fail "服务启动失败，请用 ${controller[*]} status $unit 查看详情。"
  fi
  fail "服务启动失败，请查看 $log_file。若端口已占用，可在 $install_dir/.env 中更换 PORT。"
fi

if [[ ${previous_app%/*} == "$install_dir/releases" && ${previous_app##*/} =~ ^\.install\.[a-zA-Z0-9]{8}$ ]]; then
  rm -rf -- "$previous_app"
fi
printf '管理台已启动于 %s\n管理员密码在 %s/.env 的 ADMIN_PASSWORD 中。\n' "$probe_url" "$install_dir"
if ((${#controller[@]})); then
  "${controller[@]}" enable "$unit"
  printf '服务管理命令为 %s status %s\n' "${controller[*]}" "$unit"
else
  printf '服务在后台运行，日志位于 %s\n' "$log_file"
fi
