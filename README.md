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
    image: ghcr.io/nowscott/teslamatenotifier:1.5.0
```

若 GHCR 提示需要登录，可以直接从公开 Release 加载对应架构。将 Compose 中的镜像名改为带架构后缀的完整名称，跳过 `docker compose build`。

```sh
# ARM64 将两个 amd64 换成 arm64
curl -fL https://github.com/nowscott/TeslaMateNotifier/releases/download/v1.5.0/TeslaMateNotifier-amd64.tar.gz -o image.tar.gz
docker load -i image.tar.gz
# image: ghcr.io/nowscott/teslamatenotifier:1.5.0-amd64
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

车辆 ID 可通过 `SELECT id, name FROM cars ORDER BY id` 查询。路由按车辆指定类型、车辆默认、全局指定类型、全局默认的顺序取首个配置。空数组表示跳过且推进进度。类型为 `trip`、`start`、`charge`、`weekly`、`monthly`、`yearly`。家庭汇总含所有车辆的统计，单独使用全局 `family`，必须显式指定。自定义 channels 时必须设置全局 default。不同人使用独立渠道名，避免在重试中途复用渠道名。

| type | 参数 | 载荷 |
| --- | --- | --- |
| pushplus | 可选 token，否则使用令牌文件 | HTML 或 Markdown |
| bark | token 为设备 Key，可选 url 为完整 /push 地址 | 标题和正文 |
| telegram | token、chatId | Bot sendMessage |
| wecom、dingtalk、feishu | url 为完整机器人 Webhook | 文本，不含加签逻辑 |
| serverchan | token 为 Server 酱 Turbo SendKey | title、desp |
| webhook | url 为接收地址 | JSON 含 title、content、template，HTTP 2xx 视为接收成功 |

文本渠道推荐设置 `MESSAGE_FORMAT=markdown`。各服务的长度限制、关键词和访问策略仍适用。推送失败按 1、2、4、8、15 分钟退避，最长间隔 15 分钟。已成功渠道的记录写盘后，重试只发给未成功渠道。通知过期或充电已结束时不追发旧的开始提醒。单渠道持续失败会延迟该车同类后续消息。

### 统计口径

- `reports` 默认空。月报及家庭月报每月 1 日北京时间 08:00 发送上月，年报在 1 月 1 日 08:00 发送上年。使用周报同一补发时长。手动预览不依赖自动开关。
- 行驶净能量由位置功率采样梯形积分，计入回收，跳过超过 60 秒的间隔。有效采样不足记录时长 80% 时不计该段能耗。显示覆盖里程，估算不含停车耗电。达成率为实驶距离除以表显续航减少量。
- `prices` 填 1 个固定电价或按北京时间 0 至 23 点顺序填 24 个电价（元/kWh）。行驶成本采用出发小时电价，充电完成通知优先采用数据库已记费用，缺失时按各采样时段充入增量分摊输入电量估算。报表已记费用仅汇总数据库记录。油车对比使用 `fuelPer100`（升/百公里）与 `fuelPrice`（元/升）。这些参数也可在顶层统一设置。
- 充电目标取配置的百分比 `target`，不控制车辆。预计完成时间需要有效充电功率及可用容量 `capacity`（kWh）或足够的电量增量。功率曲线按采样顺序分组。通勤按起终点电子围栏名匹配，同路线按同方向的围栏或地址 ID 匹配。
- 月年报按到达地统计常去地点和城市，足迹为终点相对位置，不包含底图。年报用电量至少 50% 的样本按月取折算满电额定续航中位数，受温度等因素影响，仅作趋势参考，无法测得真实电池健康度。
- Docker 健康检查读取最近一次成功轮询的时间。连续异常请查看日志。地名缓存写入时保留最近插入的 2000 项。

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
