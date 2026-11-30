# 公网入口巡检与恢复

固定公网地址先经过 Viaduct 的公共入口，再进入本机 HTTPS 代理和 Contractor 工作台。入口边缘偶发超时时，本机工作台通常仍然健康；只重启工作台无法缩短公网路径，还会中断正在跑的任务。

工作台前端对读取、登录和带稳定 `nonce` 的幂等操作做两次短间隔重试，覆盖 TLS 建连重置、单次尝试超过 6 秒的握手悬挂，以及公网网关返回的 408/502/503/504。每次尝试的超时会中止对应网络请求；用户或页面主动取消时立即停止，不进入下一次尝试。普通写入仍只提交一次，避免在无法确认幂等时重复产生业务动作。

`scripts/public-ingress-watchdog.ts` 把两侧状态分开核对：

1. 连续请求公网登录页，确认收到 Contractor HTML。
2. 公网三次失败后检查本机 `/health`。
3. 本机未就绪时只记录阻塞，不重启隧道。
4. 本机健康时重启固定隧道的 launchd 服务，并等待原公网地址重新返回 Contractor HTML。

巡检不改变固定地址、隧道 pin、设备配对、项目工单或通知状态。状态文件应放在运行目录，不提交到源码。脚本保存最近 20 条结果，并使用私有文件权限。

## 手动运行

```sh
npm run watchdog:public -- \
  https://collab.example.com/ \
  http://127.0.0.1:4280/health \
  cn.contractor.fixed-tunnel
```

可选环境变量：

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `CONTRACTOR_WATCHDOG_ATTEMPTS` | `3` | 判定公网失败前连续尝试次数 |
| `CONTRACTOR_WATCHDOG_RETRY_MS` | `5000` | 两次公网尝试的间隔 |
| `CONTRACTOR_WATCHDOG_TIMEOUT_MS` | `8000` | 单次请求超时 |
| `CONTRACTOR_WATCHDOG_RECOVERY_MS` | `35000` | 重启后等待恢复的时间 |
| `CONTRACTOR_WATCHDOG_STATE` | `~/.contractor/runtime/public-ingress-watchdog.json` | 不提交的状态与历史 |

## 定时运行

macOS 可以用 launchd 每分钟执行一次。把源码绝对路径、固定入口和运行状态路径写进用户级 LaunchAgent；`StartInterval` 设为 `60`，进程类型设为 `Background`。任务使用当前登录用户的 `gui/<uid>` 域，只对固定隧道执行 `launchctl kickstart -k`。

```sh
/usr/local/bin/node --import tsx /absolute/path/scripts/public-ingress-watchdog.ts \
  https://collab.example.com/ \
  http://127.0.0.1:4280/health \
  cn.contractor.fixed-tunnel
```

`ProgramArguments` 不要在日志中输出完整命令或凭据。标准输出和标准错误可以指向同一份私有运行日志。LaunchAgent 的 `WorkingDirectory` 指向源码目录，使 `node --import tsx` 能解析项目依赖。

## 判读结果

| 状态 | 含义 |
| --- | --- |
| `ready` | 公网登录页在限定时间内成功，无需操作 |
| `recovered` | 公网边缘失败、本机健康，固定隧道重启后恢复 |
| `blocked-local-unready` | 本机尚未就绪，应先排查工作台或本机服务 |
| `restart-failed` | 固定隧道进程未能重启，需要检查 launchd |
| `recovery-timeout` | 隧道已重启但公网边缘仍未恢复，属于外部入口或网络路径问题 |

公网入口恢复不能证明所有地区、运营商或 HTTP/3 路径都稳定。发布和联调时应保留延迟、状态与恢复记录，并分别报告应用失败和前端边缘失败。
