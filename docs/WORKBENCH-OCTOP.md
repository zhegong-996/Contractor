# Octop 后端接入

Octop Memory 以固定提交的 MIT 子模块接入。Super-agent 持有工单、委托和业务阶段。Contractor 保管项目成员、专家共享、技能版本、知识授权及积分账本。只读专家使用 Contractor 的 DeepSeek 模型适配器，在当前实例选定的调度器中领取、执行和回传。 [实现来源](SOURCES.md) · [调度器选择](RUNTIME-MIGRATION.md)

## 安装与配置

只读专家使用 Python 3 标准库。启用知识索引时，从固定源码安装所需子模块。

```sh
git submodule update --init upstream/octop-memory
uv venv --python 3.12 /path/to/octop-venv
uv pip install --python /path/to/octop-venv/bin/python ./upstream/octop-memory
```

工作台运行目录 `workbench.json` 的 `octop` 配置如下。模型服务和成员凭据槽由部署者设置。

```json
{
  "octop": {
    "python": "/path/to/octop-venv/bin/python",
    "profiles": [{"owner": "engineering", "model": "deepseek-v4-pro", "credential": "octop"}]
  }
}
```

对应凭据位于 `member-credentials/engineering/octop.json`，内容为 `{"apiKey":"…"}`，权限为 `0600`。专家通过其所有者的执行配置选定模型。没有个人执行配置时可创建或复制为待配置的 Agent。

## 权限与执行

`/api/octop/<project>` 提供已登录成员可见的技能版本、专家和模板。`skill` 接收 Markdown，Contractor 解析 YAML 技能声明并固定版本。`share` 分别控制指定成员对技能或专家的授权。`mount` 由 Agent 所有者挂载一份技能版本。技能作者发布下一版后，原挂载继续引用原版。

`expert` 创建本人 Agent。`template` 发布明确填写的配置及挂载引用。`clone` 按模板版本复制为新所有者的 Agent。模板的数据范围为职责、说明、模板版本和允许继续挂载的技能引用。凭据、工作区、聊天与项目私有资料通过独立执行和知识授权获得。`subagent` 类型模板可复制为独立 Agent。

标准 `/api/ticket` 入口调用专家。工单冻结专家共享代次和技能版本，分配运行时重新检查。撤权后停止或拒绝受影响的执行，原成果和装配快照停止提供正文。重新授权产生新代次。新委托可用新代次，原执行历史保留其 ID 和证据。一个成员的撤权和另一成员的独立挂载分别记录。

只读模型适配器接收该轮装配的只读输入，按部署者指定的 DeepSeek 模型运行。文件、Shell、MCP、自动转委托和外部连接器未启用。本轮临时工作区退出即清理。执行回执保存实际模型与 Token，进入现有用量及积分账本。跨引擎手动交接仍使用已验证的 Codex / Claude Code 链；Octop 共享专家需要以新的明确委托选定技能范围。

`recall?q=…` 复用 Octop Memory 的 SQLite FTS5。只将 Contractor 当前可用于项目召回的知识版本装入本次内存索引，返回时复核有效性以及来源。现有知识采用、撤权和原版本记录仍由 Contractor 负责。

## 独立运行知识索引

在 `octop.indexSocket` 指定私有 Unix socket。以相同服务账号和 `COLLAB_STATE_DIR` 运行 `npm run service:knowledge`，再启动工作台。
- **Octop 索引**只经私有 Unix socket 接收本次授权的知识片段，用原版 Octop Memory 生成临时索引，返回候选 ID。每次请求结束后销毁索引。资料失效、撤权或替代时，工作台过滤原资料及失效的派生版本，返回结果前再次核对资料版本和授权。索引停机时，指定索引的查询返回可重试错误。
索引接收本次全部授权的现行候选，以最多 96 条为一个传输批次，在同一个请求临时索引内统一排名后返回最多六条。96 不再是候选总量上限。仍由原版 Octop Memory 执行全文检索，不持久保留授权正文。断流或超出单次传输/处理保护上限会明确失败，不返回截断的部分检索结果。单帧最多 4 MiB、整次传输最多 64 MiB，输入阶段最多 10 秒；这些是运行保护边界，不能解释为无限规模索引。

`GET /health` 会实际探测 Octop FTS 能否响应，包含 `knowledge.state`、`mode`、`checkedAt`。索引故障时整体 `ready=false`、HTTP 503，`workbenchReady` 单独表示业务工作台已启动，其他仍可用的业务接口不被整体关闭。探测合并并发请求并短暂缓存三秒，不传项目正文、不调用模型。`GET /health/live` 仅表示进程存活，返回 HTTP 200。未配置 Octop 时，业务检索使用 Contractor 内置实现，健康状态显示为本地就绪。可用 `plugins.memory: "native"` 显式选择内置实现，也可以在配置 Octop 后指定 `"octop"`。

工作台的 `POST /api/project/:project/consult` 可额外指定 `knowledge: {"id":"<条目>","revision":"<知识修订>"}`，由该受限知识的所有者选择一个已授权的主题 Octop 专家。咨询和答复只出现在发起人的主题视图，经本工单独立授权后才执行。答复必须引用该修订；撤权后正文和快照随即隐藏。
