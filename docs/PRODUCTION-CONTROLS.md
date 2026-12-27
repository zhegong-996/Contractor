# 项目来源、派工与执行控制

本页对应[原审计的 9.1–9.9](PRODUCTION-CAPABILITY-AUDIT.md)。操作示例使用临时项目「门店推荐理由」。升级前备份工作台与执行账本，在独立目录验证配置，避免两个调度器同时接单。

## 维护人先核对来源和权限

在「项目 → 项目设置」调整协作者能否发起执行、设置紧急优先级、手工关联分支或 PR、采用知识候选。开关只能收紧现有权限。开启后仍需满足仓库贡献者、工单权限、知识所有权等条件。只读成员不能因此写入，管理员也不会自动加入项目。更改对后续操作生效，正在运行的工单如需停下应单独请求停止。并发修改会提示刷新。

在同一页展开「来源归属与版本记录」，按来源切换「只观察」和「按规则处理」。观察期间，结构化委托只预判归属，遇到冲突或缺少明确去向会标为需确认。观察记录不派工。部署者可在项目设置中锁定观察范围。仓库连接、GitHub 身份绑定和项目准入仍需独立配置。

| 原审计 | 当前处理和边界 |
| --- | --- |
| 9.1 跨来源 | GitHub 和 Figma共用观察记录。记录保存事件指纹、修订、时间和归属信息，按项目分页，每页 50 条。切回正式接入时，同一已观察命令不会补派。源站撤权优先于观察模式。 |
| 9.2 版本 | 工作台和 GitHub 入站记录区分评论自带提交、PR 采集时提交、入站后查询的交付分支和未知。先记事件再异步查分支。没有历史证据时无法还原消息发出时的远端 HEAD。记录仅供追踪，验收仍按冻结的检查、部署要求、当前提交和成果版本核对。 |
| 9.3 分工 | 「项目 → 职责与路由」为同一职责选牵头和候选 Agent。自动选择时核对执行能力、仓库准入、设备授权和在线状态，比较未结束工单数。同等条件优先牵头人。显式指定不改派，有多条适用职责交人工确认。 |
| 9.4 转委托 | 主单收到必需职责的提议后，按配置展开依赖图。收到的是待确认建议。前置结果未按版验收、已失效或撤权时，后续分派被阻止。子单重新查权，身份、深度和防环继续生效。已验收且仍可用的结果回填同版主单。 |
| 9.5 隔离 | Contractor 支持无网络的只读容器，每轮独立实例。原生 Codex 仍使用成员独立凭据和 SRT。Linux 会探测用户和网络命名空间，失败时不开新执行。 |
| 9.6 移动入口 | 同一工作台账号和项目权限，待办和会话指向同一张工单。 |
| 9.7 知识 | 在当前可读集合内结合关键词和本地概念相似度排序。人工搜索也可依据至少两份资料标题和适用条件的共现扩展相关词，不调用外部向量模型。自动选验收规则不使用该扩展。源站拒绝后，原文、派生知识和关联历史输出仍需通过当前授权。 |
| 9.8 治理 | 「平台管理 → 积分与额度」按发起人跨项目汇总，另保留个人代办、项目、Agent 和平台池。开启积分时按本轮报价预留，实际回执只结算一次。可给模型指定原币、目标币和固定汇率。保留原值，缺报价不按零记。 |
| 9.9 指令权 | 角色开关和数据范围同时校验。紧急度在可领取的队列头之间生效，不抢占执行，不绕开等待、重试时间或租约。主单展示前置依赖，待办可以点回主单。 |

## 来源事件接入

下列字段合入对应项目的部署配置。槽名由部署者决定，值仅放服务端。每个项目和用途都需要独立的随机密钥，至少 32 个字符。例子中的 GitHub 由部署策略锁定为观察模式。

```json
{
  "observeSources": ["github"],
  "sourceHooks": { "figma": "DESIGN_EVENTS", "acl": "ACCESS_EVENTS" }
}
```

- Figma 向 `POST /api/source-hooks/<project>/figma` 发送 JSON。把 `CONTRACTOR_HOOK_DESIGN_EVENTS` 配成该 Webhook 的 passcode。处理 PING、FILE_UPDATE、FILE_VERSION_UPDATE、FILE_DELETE。更新事件只触发对已登记文件和节点的核对，不读取回调提供的正文或 URL。轮询保留，新修订先成为候选，仍需人工采用。
- 来源权限桥向 `POST /api/source-hooks/<project>/acl` 发送 JSON，使用 `Authorization: Bearer <CONTRACTOR_HOOK_ACCESS_EVENTS 的值>`。请求形如 `{"resource":"项目资料的 ref","sequence":42,"allowed":false}`。GitHub Markdown 可附加已登记的 `path`，省略时控制该资源全部文件。每个资源和路径独立使用递增正整数序号。重复和过期通知忽略，同序号冲突拒绝。
- 拒绝会使旧授权代次失效，并向受影响的在途执行请求停止。恢复信号不授予新权限，不恢复旧快照。来源需重新核对并采用。没有接入上游事件桥的安装不能保证即时获悉源站 ACL 变化。撤权也无法收回已被外部读取的副本。

## 牵头 Agent 与依赖

下面的示例假定项目已有对应 Agent 和职责。把字段合入项目配置。`scope` 固定子任务及资料白名单，`after` 引用同一牵头人下面的职责。重复、缺失、自引用、成环或超过子任务数上限的配置会被拒绝。

```json
{
  "dispatch": [
    { "function": "review", "agent": "summary", "alternates": ["backup"] },
    { "function": "rules", "agent": "rules" },
    { "function": "delivery", "agent": "delivery" }
  ],
  "delegations": [
    { "from": "summary", "to": "rules", "scope": { "title": "核对规则", "request": "核对小屏宽度", "material": [] } },
    { "from": "summary", "to": "delivery", "after": ["rules"],
      "scope": { "title": "核对交付", "request": "逐项核对交付证据", "material": [] } }
  ]
}
```

依赖按实际牵头 Agent 匹配。若候选也要执行同样的拆分，需为该 Agent 单独配置规则。依赖只决定顺序，资料不会随父子关系自动下发。

## 执行与停机

- 在已使用 Contractor 调度器的独立环境将顶层 `localConcurrency` 设为 1–8，默认 1。并发只开放给可独立执行的本机只读工作。同一执行规则、同一工单、代码写入、远程设备租约仍串行。切换调度器前先完成原环境的迁移和回滚演练。
- 离线检查 Agent 设置 `engine` 为 `command`、`model` 为检查器标识，省略宿主命令。设置 `execution.kind` 为 `container`、`provider` 为 `offline`，`image` 填已预装镜像的完整 SHA-256 ID 或仓库摘要。镜像入口从标准输入读取含 `prompt` 和 `context` 的 JSON，输出检查结果。普通多行正文按完整成果保存，最多 4,000 字符。超过上限会要求人工核对，不能只用首行通过验收。使用结构化回执时，完整结论和出处放入唯一的 `contractor.work-result` 事件。转委托或必答请求单独提交。禁止声明卷、联网和传入账号凭据。只读根目录、非特权用户、临时目录、进程数及资源上限由执行器设置。只使用可信镜像和独立的受控 Docker 服务。
- 「暂停并请求停止」立即阻止新派工和平台模型调用，保留等待队列，向活动 Worker 请求停止。以实际停止回执为准。断线时等待，原容器服务无法核实时不释放。已经提交给模型供应商的请求可能仍产生费用。恢复不会重开已取消轮次。
- 成员限额按明确记录的发起人统计。历史无发起人记录不推算。单次使用可能超过预留，按实际量结算并限制下一次执行。固定汇率只折算有金额的回执，不请求实时汇率。

预检、启动与停止使用同一 Docker 环境。多环境机器可在工作台进程中指定 `DOCKER_CONTEXT`，也可单独设置指向本机套接字的 `DOCKER_HOST`（例如 `unix:///run/docker.sock`）。两者都设置时优先使用前者。直接填网络地址会暂停派工，请管理员选择已配置的受信环境。原服务的身份和停止状态无法核实时，保留原执行等待核对。

## 验证入口

- [观察和防重](../tests/workbench-channels.test.ts)、[版本证据与检索](../tests/workbench-controls.test.ts)、[Figma 与撤权](../tests/workbench-figma-source.test.ts)
- [分工和父子单接续](../tests/workbench-delegation-access.test.ts)、[优先级与租约](../tests/workbench-owned-scheduler.test.ts)、[HTTP 权限](../tests/workbench-project-permissions.test.ts)、[积分](../tests/workbench-token-points.test.ts)
- [容器双租户和停止确认](../tests/workbench-container.test.ts)需要本地已安装的 Docker 和预载的 BusyBox 1.37.0。在专用测试环境运行 `CONTRACTOR_TEST_CONTAINER=1 COLLAB_ALLOW_TMP_STATE=1 node --import tsx --test tests/workbench-container.test.ts`。原生执行见[成员执行隔离](MEMBER-EXECUTION-ISOLATION.md)。Linux 需同时通过命名空间探测和原生文件读写测试。
