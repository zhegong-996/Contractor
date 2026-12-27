# 原工单的交接、恢复与多轮交付

界面上的处理路径见[工单、交付与验收](WORKBENCH-FRONTEND-WORKSPACE.md)。Super-agent 仍持有 Ticket、Mandate 和 Assignment，AutoLoop 仍持有执行轮、问答、重试与 CLI 会话。新增的业务版本是同一工单内的交付版本，不是第二套任务或调度器。

```mermaid
flowchart TD
    A[产品委托已配置的研发 Agent] --> B{研发本人接单？}
    B -->|等待| C[研发待办；尚不执行代码]
    C --> B
    B -->|确认范围| D{当前读取 Agent 的资料授权有效？}
    D -->|否| E[资料负责人授权；到期或撤权后重新申请]
    E --> D
    D -->|是| F[装配确认口径、资料版本、Git 基线和代码差异]
    F --> G[AutoLoop 执行一轮]
    G -->|必答未齐| H[通知决策人；答齐后接续同版]
    H --> D
    G -->|阻塞或换 Agent| I[取消旧执行，确认进程退出]
    I --> J[复核接替人资格、代码委托及资料授权]
    J --> F
    G -->|完成| K[本版成果、提交、PR、对应 SHA 的 CI]
    K --> L{原发起人验收}
    L -->|打回| M[保留本版评审，原单开启下一版]
    M --> D
    L -->|通过| N[记录验收；形成带版本的知识候选]
    N --> O[人采用后才进入知识检索]
    O -->|来源撤权| P[收回成果与派生知识的产品端访问]
```

## 后端契约

| 动作 | 输入与约束 | 记录 |
| --- | --- | --- |
| 产品委托代码任务 | 原有 `POST /api/ticket` 的 `target` 选择项目已配置仓库；执行 Agent 所有者必须是交付成员。产品无需成为交付成员 | 发起人、受托 Agent、代码目标、待接单决定 |
| 研发接单 | `POST /api/ticket/:id/approve-development`；只允许当前或待交接 Agent 的所有者，且仍有该仓库交付资格 | `developmentApproval` 绑定 Agent 与目标摘要。换到另一人须另行确认；产品不能批准、挂 PR 或分支 |
| 交接 | 原有 `handoff`；必答先答齐，旧执行及观测到的子进程确认退出后才安排替换 | 原生新 Assignment、新执行范围；旧运行和答复留存 |
| 阻塞接续 | `POST /api/ticket/:id/resume`：`nonce`、当前 `version`、`reason`，可选完整 `baseSha` | 幂等接续请求、旧执行停止证据、新 Assignment；保持业务版本 |
| 验收打回 | `POST /api/ticket/:id/revise`：精确成果 `revision`、`reason`、`kind: rejected` | 不可覆盖的打回记录；同 Ticket 与 Mandate 开启下一版。重复提交不重复派工 |
| 验收后继续优化 | 同一接口，`kind: continued`。可提交同主题 `consultation` 的工单 ID 和成果修订，要求该咨询引用当前验收版本 | 已通过版本的验收与知识出处保留。代码单新发接单待办并保留原 PR 关联，研发确认本版后才启动 |
| 交付前本地修正 | 原发起人调用 `POST /api/ticket/:id/retry-local-code`，指定未验收的 `revision` 与 `reason`。原 PR 的提交必须仍是本轮起点，工作区须无未提交改动 | 记录撤回成果，保留原版研发授权及工单号。执行前再次核对远端，在本地保留被撤回的提交并从本轮起点接续。重复请求沿用同一次接续 |
| 重审到期成果 | 完成但未验收时，`resume` 或原有 `access` 重新向资料负责人申请 | `purpose: review`、精确成果 hash；仅恢复该成果查阅，不启动 Agent，也不能充当下一版执行授权 |
| 最终验收 | 原有 `accept`；原发起人提交当前成果修订及代码 SHA | 重新读取 GitHub PR 和对应 SHA 的 CI，核对本单运行提交、分支、仓库及基线后写入版本化验收 |

`resume` 不替代必答事项，不复活被人停止的委托，也不扩大原工单范围。换目标、额外资源或新业务范围继续走原有新单／子单入口。重复接续按请求 nonce 去重。

## 交接实际带走什么

- `task.confirmation`：从 AutoLoop 原生已答卡片读取问题、选项或文字答复、答复人、时间、来源运行与业务版本。按接替 Agent 当前授权重新检查来源；不复制另一位成员的整份 CLI 历史。
- `task.code-state`：同工单独立工作区的基线 SHA、起始提交、分支、变更路径、受托路径内 diff、未跟踪文件的路径与 hash。较大 diff 标记截断，执行端仍可在已核验工作区读取原文件。
- `task.previous-output` 与 `task.continuation`：上一版仍获准读取的成果，以及本次打回或继续优化的明确意见。
- 每轮 manifest 固定本次 Agent、所有者、委托人、配置、实际资料与授权申请编号、确认卡片编号及代码快照；装配后、运行中和接收结果时再检查授权。

已提交内容沿用本单受托记录中的最新提交；未提交内容保留在同一工作区。远端基线移动时阻塞，只有仓库交付成员能提供精确的新 `baseSha`。有未提交改动时不自动 rebase；干净工作区可按明确确认的 SHA rebase，冲突即 abort。未知 HEAD、范围外改动和不可核对的旧执行都继续阻塞，不自动覆盖或强推。

## 版本与知识

`work.version` 表示业务版本；AutoLoop `run` 表示执行轮。同版澄清、重试、授权恢复和交接可以有多个 run。`workbench_output` 保存各成果，`workbench_review` 追加 accepted／rejected／continued 记录；已有原生执行账本不变。

`GET /api/ticket/:id` 增加 `versions`，包含成果修订、运行、版本及评审；正文与评审原因按来源授权隐藏。PR 的历史快照仍用现有 `workbench_pull_version`。下一版不能使用上一版的成果修订或 CI 通过验收。验收后产生的知识以 `ticket@outputRevision` 和 `PR@SHA` 指向具体版本，后续改版不会把旧知识误指为新结论。知识采用仍由人操作，检索仍复用现有记忆索引。

工单摘要和历史里的修改理由沿用上一版成果的可见性。每次检查按 PR、SHA 和 GitHub check ID 保存，`ciAttempts` 返回已观察到的尝试及其结果。验收使用当时有效的当前检查，已经签署的验收仍指向签署时的证据。

资料执行授权与成果查阅授权分别记录。执行授权到期后，新批准产生新代次；旧结果不会因下一次执行获准而自动复活。已完成待验收成果可申请单独的查阅许可。代码单恢复查阅后仍核对本版交付证据，已发送的同版验收通知保持同一回执。撤回查阅许可后，该成果与其派生知识再次隐藏，验收事实和审计仍保留。

## 交付通知与研发退回

- 仓库交付成员首次关联 PR 后，工作台记下仓库 ID 和 PR 编号。打回时保留该关联，并清空当前版已核对的交付。现有 GitHub 轮询在同一个 PR 上查到本版受托提交、同仓工作分支和基线后，自动关联本版证据。观察到的其他 SHA 可保留 PR 历史，不能成为当前版交付。PR 或 CI 更新只更新证据和待办。
- `GET /api/ticket/:id` 的 `deliveryStatus` 表示待验收代码成果进度。缺 PR、提交不符、PR 仍是草稿、缺当前检查等情况给本次受托研发 `delivery` 待办。检查正在进行时等待；当前 SHA 的 `collab-pilot` 失败时找研发处理。提交、PR、CI 和成果可读性都通过核对后才给发起人验收待办。查阅和签署时继续按本版权限与当前 GitHub 证据校验。
- 当前行动人通过工作台查看待办和对应版本。重复处理同一事项前核对最新状态。
- 待接单研发用 `POST /api/ticket/:id/respond-development` 提交 `offer`（接单待办 ID）、`response`（`decline` 或 `return`）及 `reason`。工单等待负责人，负责人收到 `development-returned` 待办并可在原单调用 `POST /api/ticket/:id/reoffer-development`，提交原 `offer`、新 `agent` 和补充 `reason`。重新发出的委托有独立待办 ID，研发通过 `approve-development` 提交新的 `offer`。旧待办不可批准新委托。首次派工尚未执行时沿用原 Assignment；若正在等待换人，仍沿用原交接的退出核验。补充说明进入接替研发的实际上下文。

## 开源复用位置

| 来源 | 本轮采用方式 |
| --- | --- |
| [Super-agent Engine](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/engine.ts) | 直接调用现有导入的原版 `receive`、`attach`、`retryTicket`、`report` 与原版事务 Store／Effects。下一版用独立内部触发器 attach 到指定 Ticket，避免共享群话题扇出唤醒其他工单 |
| [AutoLoop](https://github.com/KKKKhazix/agent-autoloop/tree/ba8cf6d8cf24f9ce005958c15d88f2d9cff7f05d) | 继续直接用原版 Runtime、worker、cards、事件合并、取消和重试。交接包从原生卡片及执行记录装配，无新增执行队列 |

旧版本验证证据已收入[历史记录](HISTORY.md#历史工单与执行验证)。
