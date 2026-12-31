# Coturn（STUN/TURN）部署与验收说明

> 适用范围：本项目多人房间语音（`js/ui.js` + `server.js` + `GET /api/voice/ice-config`、`GET /api/room/ice-config`）。
> **未经服务器归属方明确授权，不得修改任何公网 STUN/TURN、云服务器、安全组或防火墙；本次 V1.1 交付未进行公网部署，也未改动任何公共服务器。** 本文中的 `turn.example.com`、`<TURN_SECRET>` 均为占位符，请替换为你自有且已获授权的服务器与随机密钥。
> 客户端与服务端代码均**不硬编码长期 TURN 密码**；TURN 凭证由服务端使用环境变量中的共享密钥即时生成短期 HMAC-SHA1 凭证。

## 1. 服务端已有能力

`server.js` 的 `buildVoiceIceServers(clientId)` 读取以下环境变量：

| 环境变量 | 说明 | 示例 |
| --- | --- | --- |
| `STUN_URLS` | 逗号分隔的 STUN/STUNS 列表；未设置时回退到 Google 公共 STUN；显式设为空字符串 `""` 时不回退公共 STUN | `stun:turn.example.com:3478` |
| `TURN_URLS` | 逗号分隔的 TURN/TURNS 列表；仅当同时配置密钥时启用 | `turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp` |
| `TURN_SECRET` | TURN 短期凭证共享密钥（推荐）；也兼容旧变量 `TURN_STATIC_AUTH_SECRET` | 仅存于服务端环境变量，长度建议 ≥ 32 字节随机值 |
| `TURN_TTL_SECONDS` | 短期凭证有效期（秒），默认 3600；会被限制到 `60..86400` | `600` 或 `3600` |

生成的短期凭证格式（对应 Coturn `use-auth-secret` / TURN REST API）：

- `username = <到期 Unix 时间戳秒>:<清洗后的 clientId>`（clientId 仅保留 `[a-zA-Z0-9_.-]`，最长 64 字符）
- `credential = Base64(HMAC-SHA1(TURN_SECRET, username))`
- 接口只返回 `iceServers`、`ttlSeconds`、`turnEnabled`、`generatedAt`，**不会返回 `TURN_SECRET`**。
- `clientId` 是对话客户端生成的随机标识，不是用户密码；即使同一 clientId 复用，凭证也会在 TTL 到期后失效，过期后客户端重新请求 `/api/voice/ice-config` 获取新凭证。

示例（Linux/macOS，在已获授权的部署机上）：

```bash
export STUN_URLS='stun:turn.example.com:3478'
export TURN_URLS='turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp'
export TURN_SECRET="$(openssl rand -base64 48)"
export TURN_TTL_SECONDS=600
node server.js
```

注意：`TURN_SECRET` 不要写入仓库、前端代码、日志或聊天消息；生产环境建议通过 systemd `EnvironmentFile`、容器 Secret 或密钥管理服务注入。

## 2. Coturn 安装与配置

以下以 Debian/Ubuntu 包安装 `coturn` 为例（其他发行版请按对应包管理器调整）。仅在**你拥有或被授权管理的服务器**上执行。

```bash
sudo apt-get update
sudo apt-get install -y coturn
sudo sed -i 's/^#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn
```

编辑 `/etc/turnserver.conf`（示例，按实际域名/网卡/端口调整）：

```ini
# 监听与外部地址
listening-port=3478
tls-listening-port=5349
listening-ip=0.0.0.0
external-ip=<公网IP>
relay-ip=<私网IP，如云主机有内网网卡则填写；单网卡可留空或同 listening-ip>
server-name=turn.example.com
realm=turn.example.com

# 中继端口范围（防火墙/安全组必须同步放行）
min-port=49160
max-port=49200

# 认证：长期凭证机制 + REST 短期凭证共享密钥
lt-cred-mech
use-auth-secret
static-auth-secret=<与 server.js 的 TURN_SECRET 完全一致的随机密钥>
# 也可用 static-auth-secret-file=/etc/coturn/secret 避免写在配置正文

# TLS（turns/DTLS 需要）
cert=/etc/letsencrypt/live/turn.example.com/fullchain.pem
pkey=/etc/letsencrypt/live/turn.example.com/privkey.pem

# 安全与日志
fingerprint
no-multicast-peers
no-cli
no-tlsv1
no-tlsv1_1
# verbose
# log-file=/var/log/turnserver.log
# simple-log
```

说明：

- `static-auth-secret` 与 `server.js` 的 `TURN_SECRET`（或兼容的 `TURN_STATIC_AUTH_SECRET`）必须一致；**不要**为客户端配置固定用户名/长期密码。
- 如果暂时不启用 `turns`/DTLS，可先不配置证书，并在 `TURN_URLS` 中仅使用 `turn:...:3478?transport=udp` / `tcp`。
- 云服务器需在安全组放行，主机防火墙（ufw/nftables/firewalld）也需放行：

| 端口/范围 | 协议 | 用途 |
| --- | --- | --- |
| 3478 | UDP + TCP | STUN / TURN 明文 |
| 5349 | UDP + TCP | TURN TLS / DTLS（使用 turns/stun 时） |
| 49160–49200 | UDP（建议同时放行 TCP 以兼容回退） | 中继端口范围，需与 `min-port`/`max-port` 一致 |

```bash
# 示例：ufw（按实际网卡/安全策略调整）
sudo ufw allow 3478/udp
sudo ufw allow 3478/tcp
sudo ufw allow 5349/udp
sudo ufw allow 5349/tcp
sudo ufw allow 49160:49200/udp
sudo ufw allow 49160:49200/tcp

sudo systemctl enable --now coturn
sudo systemctl restart coturn
```

## 3. 客户端/服务端联调配置

服务端设置 `STUN_URLS`、`TURN_URLS`、`TURN_SECRET`、`TURN_TTL_SECONDS` 后重启 `server.js`，确认：

```bash
# 应返回含 TURN 的 iceServers，且响应中没有密钥
curl -s 'https://<你的服务域名>/api/voice/ice-config?clientId=verify' | jq .
```

客户端语音逻辑会：

1. 进入房间/需要语音时请求 `/api/voice/ice-config`，使用返回的 STUN/TURN 配置创建 `RTCPeerConnection`；
2. 在诊断面板（语音设置中的“语音调试”）查看 `iceConfig.serverUrls`、`turnEnabled`、`ttlSeconds` 及每个对端的候选类型与路由；
3. 当 TURN 凭证接近过期或重连时重新获取配置（失败时保留既有连接并提示）。

## 4. 验证步骤

### 4.1 服务与端口

```bash
systemctl status coturn --no-pager
ss -lunpt | grep -E '3478|5349|4916|4920'
# 从外部机器测试连通性（替换 IP）
nc -vzu <公网IP> 3478
nc -vz <公网IP> 3478
```

### 4.2 STUN/TURN 凭证冒烟测试

在部署机或授权的测试机执行（需安装 `coturn` 提供的 `turnutils_uclient`）：

```bash
TURN_SECRET='<与服务器一致的 TURN_SECRET>'
USERNAME="$(date -u -d '+10 minutes' +%s):verify"
CREDENTIAL="$(printf '%s' "$USERNAME" | openssl dgst -sha1 -hmac "$TURN_SECRET" -binary | base64)"
turnutils_uclient -u "$USERNAME" -w "$CREDENTIAL" -m 1 -n 10 turn.example.com
```

（若使用 `turns`，按 `turnutils_uclient` 版本补充 `-S`/`-p 5349` 等 TLS 参数；以本机 `turnutils_uclient -h` 为准。）成功时应看到中继分配/发送成功，且无 401/403 认证错误；`journalctl -u coturn` 可见 `ALLOCATE` 和 `RELAY` 日志。

### 4.3 真机/跨网络验证

1. 两台设备分别连接不同网络（例如 Wi-Fi 与 5G 热点），一端开麦，另一端仅开喇叭（不开麦），确认能听到；
2. 打开语音调试面板，确认对端 `connectionState=connected`、收发 `bytesSent/bytesReceived > 0`；在会强制中继的网络/防火墙下，`candidateType/route` 显示 `relay`，说明 TURN 生效；
3. 轮换 `TURN_SECRET` 后重启服务端与 Coturn，旧短期凭证失效，客户端重连后自动重新获取新凭证并恢复语音；
4. 若只有 `host`/`srflx` 直连而无 `relay`，优先检查安全组/防火墙是否放行 3478、5349 和 49160–49200、`external-ip` 是否正确、Coturn 与 `server.js` 的密钥是否一致。

## 5. 回滚与安全建议

- 不做公网部署时，默认不配置 `TURN_URLS`/`TURN_SECRET` 即保持原有 STUN 行为（或配置自有内网 TURN 进行测试）。
- 不要把 `TURN_SECRET` 提交到 Git，不要发到前端或截图；如怀疑泄露，立即更换 Coturn `static-auth-secret` 与 `server.js` 的 `TURN_SECRET` 并重启两端。
- 限制 Coturn 访问来源（云安全组白名单、`denied-peer-ip` 禁止内网元数据地址、合理 `user-quota`/`total-quota`），避免被当作开放中继滥用。
- 未经授权不得对公网 STUN/TURN 服务器做任何配置修改、压测或端口扫描。
