# TeslaMateNotifier

把 TeslaMate 的行程、充电和每周用车统计发到微信。服务每分钟读取一次 PostgreSQL，通过 PushPlus 发送中文 HTML 卡片或 Markdown 消息。无需提供 Tesla 账号或车辆控制权限。

| 通知 | 触发条件 | 内容 |
| --- | --- | --- |
| 🚗 行程结束 | 默认满 1 km，结束至少 45 秒 | 起终点、里程、耗时、电量、续航，HTML 版附轨迹示意图 |
| ⚡ 充电 | 发现进行中的充电，或充电结束至少 45 秒 | 开始和结束电量、充入电量、时长、费用等 |
| 📊 周报 | 北京时间周日 20:00，默认可补发 24 小时 | 每日里程、充电、最长行程、上周对比和车辆状态 |

支持多辆车、独立收件人及家庭月报。单实例每分钟自动发现车辆，按车辆 ID 隔离进度和费用参数。项目独立于 Tesla 和 TeslaMate。

## 使用预构建镜像

从 [Releases](https://github.com/nowscott/TeslaMateNotifier/releases) 获取对应版本的 Compose 文件、环境示例和镜像。无需本地编译。Linux AMD64 和 ARM64 均可用。将下文 Compose 配置中的 `build: .` 替换成以下镜像配置。

```yaml
    image: ghcr.io/nowscott/teslamatenotifier:2.0.4
```

若 GHCR 提示需要登录，可以直接从公开 Release 加载对应架构。将 Compose 中的镜像名改为带架构后缀的完整名称，跳过 `docker compose build`。

```sh
# ARM64 将两个 amd64 换成 arm64
curl -fL https://github.com/nowscott/TeslaMateNotifier/releases/download/v2.0.4/TeslaMateNotifier-amd64.tar.gz -o image.tar.gz
docker load -i image.tar.gz
# image: ghcr.io/nowscott/teslamatenotifier:2.0.4-amd64
```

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
   GRANT SELECT ON cars, drives, positions, charging_processes, charges, addresses, geofences, states TO notifier;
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

## 管理面板

默认关闭。面板和通知进程共用一个容器，不需要额外的 Web 服务。首次部署可在项目目录用 `openssl rand -hex 32 > .admin-token` 生成独立令牌，限制文件权限并确保容器 UID 1000 可读。请勿使用 PushPlus Token 作为登录令牌。

在 Compose 的 notifier 服务合并以下字段，保留原有的环境变量和数据卷。运行 `docker compose up -d notifier` 后在 Docker 主机访问 [本机面板](http://127.0.0.1:8787)，用文件中的令牌登录。

```yaml
    ports:
      - "127.0.0.1:8787:8787"
    environment:
      ADMIN_HOST: 0.0.0.0
      ADMIN_TOKEN_FILE: /run/admin-token
    volumes:
      - ./.admin-token:/run/admin-token:ro
```

远程管理请使用受保护的 HTTPS。支持将包含 `cert.pem` 和 `key.pem` 的目录以只读方式挂载到 `/run/tls` 并设置 `ADMIN_TLS_DIR=/run/tls`。仅向可信网络开放。管理令牌授予完整配置、查看车辆和测试发送权限。退出登录清除当前标签页的会话，轮换令牌后请重建容器。

- **用车概览** 展示本月里程、充电、近 14 天里程图和最近行程。切换车辆后可查看单车统计。
- **消息预览** 支持已保存渠道和无密钥模拟渠道，与实际投递共用内容生成逻辑。面板只查地名缓存，不发起外部地理请求。HTML 在沙箱中模拟，客户端过滤及最终展示仍取决于平台。测试按钮需要确认，只发送固定测试文字。
- **推送记录** 最近 300 次操作保存在 `DATA_DIR/notifications.sqlite`，面板展示最新 100 条。接口接收成功不保证最终送达。失败消息保留原文用于重发，重发时使用当前同名渠道，变更接收人后请勿重发旧内容。数据库含隐私，请保护数据目录。
- **配置** 面板保存后立即生效，`DATA_DIR/panel.json` 优先于 SETTINGS_FILE。配置含密钥，页面对已保存的地址和令牌脱敏。如需恢复文件配置，停服务，备份并移走 panel.json 后再启动。
- **系统状态** 区分轮询、MQTT 连接和车辆状态。数据为最近上报值，离线时可能滞后。

### 实时车辆提醒

可选。为 TeslaMate 配置 MQTT，并给通知服务分配仅订阅 `teslamate/cars/+/+` 的账号。设置 `MQTT_HOST`、`MQTT_PORT`（默认 1883）、`MQTT_USERNAME`、`MQTT_PASSWORD`，部署有命名空间时还需 `MQTT_NAMESPACE`。跨主机连接请使用 TLS 和对应端口，设置 `MQTT_TLS=true`。不向公网发布 MQTT 端口。参考 [TeslaMate MQTT 主题](https://docs.teslamate.org/docs/integrations/mqtt/)。

提醒默认关闭，在车辆提醒页逐车选择。低电量、停车掉电、停车后持续在线及自定义胎压阈值可利用数据库。未锁车、车窗未关、疑似充电中断、到家未插枪需对应的实时主题。车锁和车窗还要求车内无人。离线、休眠或位置采样超过 15 分钟暂停判断。停车掉电以末次行程结束电量为基准，期间有充电便跳过。车辆本身的警告和实际状态为准，本工具不控制车辆。

## 多车、渠道与报表

原有 PushPlus 用户无需更改配置。默认所有车辆发往原令牌，仅自动发送行程、充电和周报。若车辆属于不同人，启动前请先配置独立路由。

1. 将 `settings.example.json` 复制为 `settings.json`，限制读取权限并保证容器 UID 1000 可读。此文件可含密钥，请勿提交。
2. 在 Compose 的 notifier 服务下，将 `SETTINGS_FILE: /run/settings.json` 加入现有 environment，将 `- ./settings.json:/run/settings.json:ro` 加入现有 volumes。完全不用 PushPlus 时可以删除 Compose 中的令牌变量、服务 secrets 和顶层 secrets。
3. 用 `check` 验证后重新创建容器。以下为格式示例，电价、油耗、容量、目标及收件人均需替换。只填写已知参数。

```json
{
  "reports": ["monthly", "yearly", "family"],
  "channels": {
    "owner": {"type":"pushplus"},
    "spouse": {"type":"bark","token":"DEVICE_KEY"},
    "group": {"type":"feishu","url":"https://example.invalid/robot"}
  },
  "routes": {"default":[], "family":["group"]},
  "cars": {
    "1": {
      "routes":{"default":["owner"],"weekly":["owner","group"]},
      "prices":[0.65], "target":80, "capacity":60,
      "fuelPer100":7.5, "fuelPrice":7.8,
      "home":"家", "work":"公司"
    },
    "2": {"routes":{"default":["spouse"]},"prices":[0.8]}
  }
}
```

车辆 ID 可通过 `SELECT id, name FROM cars ORDER BY id` 查询。路由按车辆指定类型、车辆默认、全局指定类型、全局默认的顺序取首个配置。空数组表示跳过且推进进度。类型为 `trip`、`start`、`charge`、`weekly`、`monthly`、`yearly`、`alert`。家庭汇总含所有车辆的统计，单独使用全局 `family`，必须显式指定。自定义 channels 时必须设置全局 default。不同人使用独立渠道名，避免在重试中途复用渠道名。

| type | 参数 | 载荷 |
| --- | --- | --- |
| pushplus | 可选 token，否则使用令牌文件 | HTML 或 Markdown |
| bark | token 为设备 Key，可选 url 为完整 /push 地址 | 标题和正文 |
| telegram | token、chatId | Bot sendMessage |
| wecom、dingtalk、feishu | url 为完整机器人 Webhook | Markdown、卡片或文本，不含加签逻辑 |
| serverchan | token 为 Server 酱 Turbo SendKey | title、desp |
| webhook | url 为接收地址 | JSON 含 title、content、template，HTTP 2xx 视为接收成功 |

PushPlus 默认保留内联 HTML，支持强调色、隐藏地图、摘要、Markdown 及纯文本。按普通微信渠道保守限制标题 100 字、正文 20000 字。超限优先去地图，然后简洁卡片，最后纯文本截短。每个令牌在本实例按每分钟 5 次、每天 200 次、相同正文每小时 3 次限制请求。其他服务共用令牌时仍可能触及平台限制。详见 [PushPlus 发送限制](https://www.pushplus.plus/doc/help/limit.html)。

Telegram 使用转义 HTML，Bark 以设备分组推送，企业微信与钉钉支持 Markdown，飞书默认交互卡片，Server 酱使用 Markdown，Webhook 发送 JSON。各渠道可选前缀、附加文字和精简模式。预览中的长度为本项目正文预算，平台可能另计封装长度。

各服务的长度限制、关键词和访问策略仍适用。推送失败按 1、2、4、8、15 分钟退避，最长间隔 15 分钟。已成功渠道的记录写盘后，重试只发给未成功渠道。通知过期或充电已结束时不追发旧的开始提醒。单渠道持续失败会延迟该车同类后续消息。

### 充电订单导入接口

充电截图可由外部工具（如豆包）识别成结构化订单后调用接口入账。接口使用独立导入令牌，不需要管理面板令牌，也不能用导入令牌访问其他面板接口。生成令牌：`openssl rand -hex 32 > .import-token`，并在 Compose 的 notifier 服务中增加 `IMPORT_TOKEN_FILE: /run/import-token` 及只读挂载 `- ./.import-token:/run/import-token:ro`。

默认只预览匹配结果，确认后才写入 `panel.json`：

```sh
# 1. 预览：按 carId 与结束时间 ±5 分钟内匹配 TeslaMate 充电记录，并核对电量
curl -sS -H "Authorization: Bearer $(cat .import-token)" -H 'Content-Type: application/json' \
  -d '{"order":{"carId":1,"endedAt":"2026-12-31T19:30:00+08:00","paid":38.5,"kwh":52.3,"station":"某某充电站","orderId":"A123","reason":"complete"}}' \
  http://127.0.0.1:8787/api/import/preview

# 2. 确认入账：confirmChargeId 取预览结果中的 chargeId
curl -sS -H "Authorization: Bearer $(cat .import-token)" -H 'Content-Type: application/json' \
  -d '{"order":{"carId":1,"endedAt":"2026-12-31T19:30:00+08:00","paid":38.5,"kwh":52.3,"station":"某某充电站","orderId":"A123","reason":"complete"},"confirmChargeId":123}' \
  http://127.0.0.1:8787/api/import/confirm
```

预览状态：`matched`（唯一匹配）、`ambiguous`（多条相符，需传 `confirmChargeId`）、`unmatched`（找不到记录）、`energy_mismatch`（订单电量与车端输入相差超过 max(0.3 kWh, 15%)）、`conflict`（订单号或结束时间重复、TeslaMate 已记费用不一致、已有不同订单记录）。重复提交相同内容不会改动配置。入账后 `importRevision` 更新为新的 UUID，便于核对是否生效。

### 统计口径

- `reports` 默认空。月报及家庭月报每月 1 日北京时间 08:00 发送上月，年报在 1 月 1 日 08:00 发送上年。使用周报同一补发时长。手动预览不依赖自动开关。
- 行驶净能量由位置功率采样梯形积分，计入回收，跳过超过 60 秒的间隔。有效采样不足记录时长 80% 时不计该段能耗。显示覆盖里程，估算不含停车耗电。达成率为实驶距离除以表显续航减少量。
- `prices` 填 1 个固定电价或按北京时间 0 至 23 点顺序填 24 个电价（元/kWh）。行驶成本采用出发小时电价，在费用与报表中，可为最近 10 条充电填写订单实付、计费电量和站名。单车配置的 `receipts` 按充电 ID 记录 `paid`（元）、`kwh`（度）和可选 `station`、`orderId`、`reason`（`manual`/`complete`/`fault`/`unknown`）、`endedAt`（UTC ISO 时间）。单车配置的 `stationTariffs` 按站名单独配置电价，如 `{"某充电站": "00:00=0.45, 08:00=1.1, 22:00=0.45"}`，只影响估算，不会把单次订单折合单价当成长期费率。只保存在本服务，不回写 TeslaMate。每笔按订单实付、数据库费用、单次暂估的顺序取值，均缺失时充电完成通知可按分时电价估算。订单计费电量、车端估算输入量和电池充入量分开显示。单车配置中的 `chargePrices` 按充电 ID 指定单价，仅乘以本次电网输入量，不用于其他充电或行程。已有费用（含零元）优先，暂估与实记分列。油车对比使用 `fuelPer100`（升/百公里）与 `fuelPrice`（元/升）。这些参数也可在顶层统一设置。
- 充电目标取配置的百分比 `target`，不控制车辆。预计完成时间需要有效充电功率及可用容量 `capacity`（kWh）或足够的电量增量。功率曲线按采样顺序分组。通勤按起终点电子围栏名匹配，同路线按同方向的围栏或地址 ID 匹配。
- 月年报按到达地统计常去地点和城市，足迹为终点相对位置，不包含底图。年报用电量至少 50% 的样本按月取折算满电额定续航中位数，受温度等因素影响，仅作趋势参考，无法测得真实电池健康度。
- Docker 健康检查读取最近一次成功轮询的时间。连续异常请查看日志。地名缓存写入时保留最近插入的 2000 项。

## 隐私与配置

**实际发送时，已选渠道会收到通知正文。** 正文可能包含车辆名称、地点、路线、时间和内网链接。预览会把正文打印到终端。分享日志、截图或问题报告前请脱敏。

默认使用 TeslaMate 已有地址和电子围栏，轨迹图在本地生成。设为 `EXTERNAL_GEOCODING=true` 后，起终点、充电点或沿途采样坐标可能发送给 Nominatim 和 Overpass，**命令行预览时也一样**。可指定自建服务。使用公共服务前请核对其使用政策和署名要求。地图数据来自 [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)。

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
- 车辆 1 继续使用 `state.json`，其他车辆使用 `state-车辆ID.json`，家庭进度保存在 `state-0.json`。命名卷保存这些文件 和可选的 `geocode-cache.json`。升级前备份，迁移时沿用原数据目录，避免两个实例同时运行。不要用 `docker compose down -v` 清除进度。修改 Token 后重新创建容器。
- 旧版升级请显式配置访问地址和地理查询开关。若已有状态文件无法读取或格式错误，请检查权限或恢复备份。推送失败会在后续轮询重试。服务已接收但进度尚未落盘时中断，可能重复通知。

## 本地开发

需要 Node.js 24 或更高版本。测试使用模拟数据库和推送接口。

```sh
npm ci
npm test
node --env-file=.env dist/index.js trip 123 --car=1 --dry
node --env-file=.env dist/index.js charge --dry
node --env-file=.env dist/index.js weekly --dry
node --env-file=.env dist/index.js monthly --car=1 --dry
node --env-file=.env dist/index.js yearly --car=1 --dry
node --env-file=.env dist/index.js family --dry
```

多车时除家庭汇总外，预览和手动发送需指定 `--car=ID`。本地运行时把 `DATABASE_HOST` 改成主机可访问的地址，实际推送还需在 `.env` 中指定 `PUSHPLUS_TOKEN_FILE=./.pushplus-token`。所有预览命令去掉 `--dry` 都会尝试真实发送，且不修改自动任务进度。`once` 会执行一轮真实任务并更新进度，`daemon` 持续运行，两者均不接受 `--dry`。

## 许可证

[MIT](LICENSE) © 2026 NowScott
