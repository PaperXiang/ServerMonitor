# BlockPulse

面向 Minecraft Java 版玩家的公开服务器状态页。项目使用 Minecraft Server List Ping 获取在线状态、延迟、MOTD、图标和玩家数，并通过 RCON 执行每台服务器独立配置的 TPS 命令。历史检测结果保存在 PostgreSQL 中。

## 功能

- 无需登录的公开玩家状态页
- 在线状态、延迟、MOTD、服务器图标与玩家数
- RCON TPS 检测
- Bukkit/Paper `tps` 解析器
- Forge/Fabric + spark `spark tps` 解析器
- 可配置正则表达式的自定义 TPS 解析器
- 每台服务器独立的地址、端口、RCON 和查询命令
- 24 小时、7 天、30 天历史图表
- 在线率与离线/恢复事件记录
- PostgreSQL 自动建表及历史数据清理
- 单容器应用 + PostgreSQL 的 Docker Compose 部署

## 快速部署

### 1. 配置 Minecraft RCON

在每台 Minecraft 服务器的 `server.properties` 中配置：

```properties
enable-rcon=true
rcon.port=25575
rcon.password=请使用足够长的随机密码
```

重启 Minecraft 服务器后生效。不要把 RCON 端口直接暴露到公网；只允许监控服务所在主机或 Docker 网络访问。

### 2. 创建环境配置

```bash
cp .env.example .env
```

至少修改：

```dotenv
APP_PORT=33004
DATABASE_URL=postgresql://用户名:数据库密码@数据库地址:5432/数据库名
MC_SERVER_HOST=host.docker.internal
MC_SERVER_DISPLAY_ADDRESS=play.example.com
MC_RCON_HOST=host.docker.internal
MC_RCON_PASSWORD=你的RCON密码
```

如果 Minecraft 服务就在 Docker 宿主机上，Windows 和 macOS 通常使用 `host.docker.internal`。Linux 已通过 Compose 的 `host-gateway` 映射支持该地址。

### 3. 启动

使用外部 PostgreSQL 时，运行仅包含应用的生产配置：

```bash
docker compose -f compose.production.yml up -d --build
```

容器内部监听 `3000`，宿主机仅在回环地址映射 `127.0.0.1:33004`：

```bash
curl http://127.0.0.1:33004/api/health
```

如需部署第二个实例，在对应 `.env` 中设置 `APP_PORT=33005`，后续实例依次使用 `33006`、`33007`。

查看日志：

```bash
docker compose -f compose.production.yml logs -f app
```

### 4. 配置外部 Nginx

以下示例假设 Nginx 安装在同一台 Linux 宿主机：

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name status.example.com;

    location / {
        proxy_pass http://127.0.0.1:33004;
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_connect_timeout 10s;
        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
    }
}
```

检查并重新加载 Nginx：

```bash
sudo nginx -t
sudo systemctl reload nginx
```

如果 Nginx 自身也运行在 Docker 中，不要使用宿主机回环地址映射；应让两个容器加入同一个 Docker 网络，并用服务名 `app:3000` 作为 `proxy_pass` 上游。

## 多服务器配置

复制示例配置：

```bash
cp config/servers.example.json config/servers.json
```

然后在 `docker-compose.yml` 中取消以下注释：

```yaml
volumes:
  - ./config/servers.json:/app/config/servers.json:ro
```

文件配置优先于单服务器环境变量。配置示例：

```json
{
  "id": "survival",
  "name": "生存服务器",
  "host": "host.docker.internal",
  "port": 25565,
  "displayAddress": "play.example.com",
  "rcon": {
    "host": "host.docker.internal",
    "port": 25575,
    "password": "replace-me",
    "timeoutMs": 5000
  },
  "tps": {
    "command": "tps",
    "parser": "bukkit"
  }
}
```

### TPS 解析模式

#### Bukkit / Paper

```json
"tps": {
  "command": "tps",
  "parser": "bukkit"
}
```

#### Forge / Fabric + spark

```json
"tps": {
  "command": "spark tps",
  "parser": "spark"
}
```

#### 自定义返回格式

```json
"tps": {
  "command": "performance",
  "parser": "regex",
  "regex": "Current TPS\\s*[:=]\\s*([0-9]+(?:\\.[0-9]+)?)",
  "captureGroup": 1
}
```

正则表达式必须把 TPS 数值放在 `captureGroup` 指定的捕获组中。

## 本地开发

需要 Node.js 22 和可访问的 PostgreSQL。

```bash
npm install
cp config/servers.example.json config/servers.json
```

设置数据库连接后启动：

```bash
DATABASE_URL=postgresql://servermonitor:password@localhost:5432/servermonitor npm run dev
```

Windows PowerShell：

```powershell
$env:DATABASE_URL = "postgresql://servermonitor:password@localhost:5432/servermonitor"
npm run dev
```

前端开发服务器默认为 `5173`，API 默认为 `3001`。Vite 会自动代理 `/api` 请求。

## 常用环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_PORT` | `33004` | 供宿主机 Nginx 使用的回环端口，后续实例可依次使用 33005、33006 |
| `POLL_INTERVAL_MS` | `30000` | 检测间隔，最低 5 秒 |
| `RETENTION_DAYS` | `30` | 历史数据保留天数 |
| `DATABASE_URL` | - | PostgreSQL 连接地址 |
| `SERVERS_JSON` | - | 多服务器 JSON 数组，可替代配置文件 |
| `MC_TPS_COMMAND` | `tps` | 单服务器模式的 TPS 命令 |
| `MC_TPS_PARSER` | `bukkit` | `bukkit`、`spark` 或 `regex` |

## API

- `GET /api/health`：数据库与 API 健康状态
- `GET /api/servers`：所有服务器当前状态及网络汇总
- `GET /api/servers/:serverId?range=24h|7d|30d`：单台服务器历史与事件

所有 API 均为只读公开接口，RCON 密码和内部错误信息不会返回给前端。

## 数据安全

- `.env` 和 `config/servers.json` 已被 Git 忽略。
- 状态页不提供登录或管理入口。
- RCON 仅由 Node.js 后端访问，浏览器不会接触 RCON 凭据。
- 建议使用防火墙限制 RCON 来源，并为不同服务器使用不同密码。
