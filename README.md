# TeslaMateNotifier

把 TeslaMate 的行程、充电和每周用车统计发到微信。服务每分钟读取一次 PostgreSQL，通过 PushPlus 发送中文 HTML 卡片或 Markdown 消息。无需提供 Tesla 账号或车辆控制权限。

| 通知 | 触发条件 | 内容 |
| --- | --- | --- |
| 🚗 行程结束 | 默认满 1 km，结束至少 45 秒 | 起终点、里程、耗时、电量、续航，HTML 版附轨迹示意图 |
| ⚡ 充电 | 发现进行中的充电，或充电结束至少 45 秒 | 开始和结束电量、充入电量、时长、费用等 |
| 📊 周报 | 北京时间周日 20:00，默认可补发 24 小时 | 每日里程、充电、最长行程、上周对比和车辆状态 |

适合单车、单实例使用。行程与充电任务按全库 ID 记录进度，多辆车交错结束时可能漏报。周报只取 ID 最小的车辆。项目独立于 Tesla 和 TeslaMate。

## Docker Compose 部署

准备已有的 TeslaMate、可访问其数据库的 Docker 网络，以及绑定微信的 PushPlus Token。在源码根目录执行以下步骤。

1. 用 `docker network ls` 确认 TeslaMate 数据库所在网络。复制配置并创建本地凭据文件。

   ```sh
   cp .env.example .env
   touch .pushplus-token
   chmod 600 .env .pushplus-token
   ```

2. 在 `.env` 填入网络名、数据库连接信息及手机能访问的 TeslaMate 和 Grafana 地址。默认的 localhost 仅作示例。建议使用专用只读账号，授予目标库连接、对应 schema 使用权限，以及以下表的 SELECT 权限。

   ```sql
   GRANT SELECT ON cars, drives, positions, charging_processes, charges, addresses, geofences TO notifier;
   ```

3. 将 Token 单独写入 `.pushplus-token`，只放令牌本身。Linux 上 Compose 以文件挂载密钥，确保容器内 node 用户（UID 1000）能读取它，例如用文件 ACL 单独授权。先检查配置和预览周报。

   ```sh
   docker compose config -q
   docker compose build
   docker compose run --rm notifier node dist/index.js check
   docker compose run --rm notifier node dist/index.js weekly --dry
   docker compose run --rm notifier node dist/index.js trip --dry
   ```

4. 确认内容后启动。首次运行跳过已结束的历史行程和充电，周报若处于补发窗口则可能立即发送。

   ```sh
   docker compose up -d
   docker compose logs -f --tail 50 notifier
   ```

## 隐私与配置

**实际发送时，PushPlus 会收到通知正文。** 正文可能包含车辆名称、地点、路线、时间和内网链接。预览会把正文打印到终端。分享日志、截图或问题报告前请脱敏。

默认使用 TeslaMate 已有地址和电子围栏，轨迹图在本地生成。设为 `EXTERNAL_GEOCODING=true` 后，起终点、充电点或沿途采样坐标可能发送给 Nominatim 和 Overpass，**预览时也一样**。可指定自建服务。使用公共服务前请核对其使用政策和署名要求。地图数据来自 [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)。

| 环境变量 | 默认值或用途 |
| --- | --- |
| `TESLAMATE_NETWORK` | Compose 使用的现有网络，默认 `teslamate_default` |
| `DATABASE_HOST` / `DATABASE_PORT` / `DATABASE_NAME` | `database` / `5432` / `teslamate` |
| `DATABASE_USER` / `DATABASE_PASS` | 示例使用只读账号 `notifier`，需自行创建并配置密码 |
| `TESLAMATE_URL` / `GRAFANA_URL` | 消息内的访问地址 |
| `PUSHPLUS_TOKEN_FILE` | Compose 挂载至 `/run/secrets/pushplus` |
| `PUSHPLUS_API` / `PUSHPLUS_TIMEOUT_MS` | `https://www.pushplus.plus/send`，超时 20000 毫秒 |
| `MESSAGE_FORMAT` | `html` 或 `markdown` |
| `SETTLE_SECONDS` / `MIN_TRIP_KM` | 结束等待秒数和最低行程公里数，默认 45 和 1 |
| `WEEKLY_MODE` | `current` 默认周日发送当周进度，`full` 周一发送上个完整自然周 |
| `WEEKLY_TIME` | 北京时间，24 小时制 HH:mm，默认 `20:00` |
| `WEEKLY_CATCHUP_HOURS` | 周报补发窗口，默认 24 小时 |
| `EXTERNAL_GEOCODING` | 默认 `false`，仅显式设置 `true` 开启 |
| `NOMINATIM_URL` / `NOMINATIM_USER_AGENT` / `NOMINATIM_TIMEOUT_MS` | 反查接口、请求标识、超时（默认 8000 毫秒） |
| `OVERPASS_URL` / `OVERPASS_RADIUS_M` / `OVERPASS_TIMEOUT_MS` | 逗号分隔的接口地址、搜索半径（1200 米）、超时（8000 毫秒） |
| `DATA_DIR` | 容器默认 `/data`，本地默认 `~/.teslamate-notifier` |

## 运行和升级

- 周报按记录开始时间归属，与前一个完整自然周比较。默认模式统计周一零点至周日发送时刻，之后的记录不计入自动周报。手动预览统计本周截至当前。
- 如需覆盖周日夜间，设置 `WEEKLY_MODE=full` 和 `WEEKLY_TIME=08:00`，周一早上收到上周一零点至本周一零点前的完整周报。手动预览也使用这个周期。补发按原定时间计算，两种模式以报告所属周日去重。
- `check` 检查状态文件能否加载、令牌文件是否非空、数据库表能否读取。首次启动允许没有状态文件。自检不访问推送接口，无法验证令牌有效性。
- 命名卷保存 `state.json` 和可选的 `geocode-cache.json`。升级前备份，迁移时沿用原数据目录，避免两个实例同时运行。不要用 `docker compose down -v` 清除进度。修改 Token 后重新创建容器。
- 旧版升级请显式配置访问地址和地理查询开关。若已有状态文件无法读取或格式错误，请检查权限或恢复备份。推送失败会在后续轮询重试。服务已接收但进度尚未落盘时中断，可能重复通知。

## 本地开发

需要 Node.js 24 或更高版本。测试使用模拟数据库和推送接口。

```sh
npm ci
npm test
node --env-file=.env dist/index.js trip 123 --dry
node --env-file=.env dist/index.js charge --dry
node --env-file=.env dist/index.js weekly --dry
```

本地运行时把 `DATABASE_HOST` 改成主机可访问的地址，实际推送还需在 `.env` 中指定 `PUSHPLUS_TOKEN_FILE=./.pushplus-token`。所有预览命令去掉 `--dry` 都会尝试真实发送，且不修改自动任务进度。`once` 会执行一轮真实任务并更新进度，`daemon` 持续运行，两者均不接受 `--dry`。

## 许可证

[MIT](LICENSE) © 2026 NowScott
