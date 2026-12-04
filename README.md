# 飞书中转台

飞书群自定义机器人的 Webhook 中转服务。把生成的地址填入发送软件后，中转台会将消息发往对应群聊。配置了签名密钥的中转会自动补上飞书要求的时间戳与签名。

## Linux 一键部署

在服务器上运行以下命令。安装器复用已安装的 Node.js 24+，也可为 Linux x86-64 或 ARM64 下载并校验 Node.js 24。需有 Bash、`curl`、`tar` 和 `flock`（通常由 `util-linux` 提供）。

```sh
curl -fsSL --retry 2 --connect-timeout 8 --max-time 20 \
  -H 'Accept: application/vnd.github.raw+json' \
  https://api.github.com/repos/qiuyuxc/feishu-relay/contents/install.sh | bash
```

默认安装到 `~/.local/share/feishu-relay`。脚本生成管理员密码到该目录的 `.env`，启动并检查 HTTP 服务。检测到可用的 systemd 时注册服务，否则以后台进程运行，日志路径会在安装后显示。再次运行同一条命令可升级，沿用原有 `.env` 和 `data/`。从本地源码部署可在仓库目录运行 `bash install.sh`。

默认管理地址为 `http://127.0.0.1:8787`。在远程服务器上可用 `ssh -L 8787:127.0.0.1:8787 用户名@服务器` 登录后，在本机浏览器打开该地址。发信软件需要访问服务时，见下方「使用域名或 IP」。

| 安装参数 | 用途 |
| --- | --- |
| `FEISHU_RELAY_DIR` | 指定安装目录 |
| `FEISHU_RELAY_HOST` | 首次安装时的监听地址，例如 `0.0.0.0` |
| `FEISHU_RELAY_PORT` | 首次安装时的端口 |
| `FEISHU_RELAY_PUBLIC_URL` | 首次安装时填写固定对外地址 |
| `FEISHU_RELAY_TRUSTED_PROXIES` | 首次安装时填写信任的反向代理 IP 或网段 |

使用管道安装时，把参数加在 `bash` 前，例如将末尾改为 `| FEISHU_RELAY_PORT=8080 bash`。后续配置可在安装目录的 `.env` 中编辑，然后重新运行安装脚本。

## 手动启动

需要 Node.js 24 或更新版本。服务使用 Node.js 内置的 SQLite，无需安装依赖。

```sh
umask 077
cp -n .env.example .env
```

在 `.env` 中填写 `ADMIN_PASSWORD`，至少 12 个字符。然后在项目目录启动服务。

```sh
npm start
```

打开 <http://127.0.0.1:8787> 并用管理员密码登录。在后台的「新建中转」填入飞书机器人的原始 Webhook。飞书机器人已启用签名校验时，再填写签名密钥。复制生成的地址，替换软件中原来的 Webhook。可在「管理」中更换机器人配置、发送测试消息或删除地址。编辑配置和白名单时，已生成的地址保持有效。

后台的「发送测试」直接向飞书发一条消息来验证机器人配置。要验证中转地址和 IP 白名单，从实际运行发送软件的机器向中转地址发送 POST 请求。

## 中转地址签名

在「管理 → 中转地址签名」生成密钥，复制到发送软件的签名设置，再启用校验。已有地址默认关闭这项校验，原来只填写了 URL 的软件可以继续调用。中转密钥用于**发送软件到中转台**这一段。飞书机器人本身启用签名校验时，**中转台到飞书**使用飞书为该机器人配置的密钥。

签名格式与飞书自定义机器人一致。请求为 JSON，带顶层 `timestamp` 和 `sign`。`timestamp` 是 Unix 秒时间戳，允许与服务器时间相差最多 1 小时。`sign` 是 HMAC-SHA256 的 Base64 结果，以 `timestamp + "\n" + 密钥` 为 HMAC 密钥、空字符串为数据。校验失败返回 `401`。签名只覆盖时间戳，部署时使用 HTTPS 保护请求内容。

轮换密钥时可以让旧密钥立即失效，或继续接受 1 小时或 24 小时。更新发送软件后，也可以提前停用旧密钥。重复轮换只保留最近一把旧密钥。中转地址在整个过程中保持不变。

## 使用域名或 IP

| 环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 后台密码 | 启动前设置 |
| `HOST` | 监听地址。局域网直连可设为 `0.0.0.0` | `127.0.0.1` |
| `PORT` | 监听端口 | `8787` |
| `PUBLIC_BASE_URL` | 固定对外地址，如 `https://relay.example.com` 或 `http://192.168.1.20:8787`。可含端口 | 浏览器打开管理台时使用的域名或 IP |
| `TRUSTED_PROXY_CIDRS` | 可提供 `X-Forwarded-For` 的代理 IP 或 CIDR，用逗号分隔 | 按 TCP 对端识别来源 IP |
| `DATA_DIR` | 数据及本地加密密钥目录 | `./data` |

公网访问可在完成 HTTPS 配置后通过反向代理接入。下面是 Nginx 作为单层反向代理时的配置，放到对应域名的 HTTPS `server` 块中。对外的完整中转地址包含调用凭证，示例关闭了 `/hook/` 的访问日志。

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}

location /hook/ {
    access_log off;
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

对应 `.env` 可设置 `PUBLIC_BASE_URL=https://relay.example.com`、`TRUSTED_PROXY_CIDRS=127.0.0.1`，并保留默认的监听地址。多层代理只将实际代理加入信任列表，并保证代理链从可信连接追加或覆盖转发头。管理台的「访问控制」页显示本次访问识别到的 IP。

## 消息和白名单

- 收到带 `msg_type` 的飞书 JSON 时保留其消息内容。配置密钥时重新生成 `timestamp` 和 `sign`，无密钥时省略这两个字段。编辑已签名的地址时，留空保留原密钥，也可勾选「移除当前密钥」切换为无签名转发。
- `text/plain`、JSON 字符串和 `{"text":"消息"}` 会转换为飞书文本消息，其他 JSON 以文本发送。中转签名字段在转发前移除。发送给飞书的消息上限为 20 KB。
- 每个地址可以设置最多 64 条 IPv4、IPv6 或 CIDR 规则。规则留空时，任何持有完整中转地址的客户端都可以调用。中转台白名单填**发送软件的出口 IP**。飞书侧也启用了 IP 白名单时，在飞书中填**中转服务器的出口 IP**。
- 发送成功会返回 `code: 0`。白名单拒绝返回 `403`，地址删除后返回 `404`。若飞书拒收，返回对应的 `upstreamCode`（如飞书提供业务错误码）。
- 飞书 Webhook、飞书机器人签名密钥和中转签名密钥在 SQLite 中加密保存。迁移和备份服务时，把 `relays.sqlite` 与 `secret.key` 一起保存。服务重启后，管理员需要重新登录。

[飞书自定义机器人官方文档](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)

## 许可证

[MIT](LICENSE)
