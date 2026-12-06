# 本机数据放在哪里

MotionHarness 把本机数据按“属于谁”分开保存。作品、源码和素材留在工程里；个人习惯跟着用户走；可以重建的运行记录留在宿主目录。浏览器存储只做首屏缓存或单个浏览器的临时记忆，不作为本地宿主设置的来源。

| 位置 | 内容 | 说明 |
|---|---|---|
| 用户设置目录：macOS/Linux `~/.config/mh`，Windows `%LOCALAPPDATA%\mh\settings`，可用 `MH_SETTINGS_DIR` 覆盖 | `studio-preferences.json`：主题、界面语言（未设置时跟随浏览器）、键盘快捷键、预览性能提示；`software-update.json`：自动检查、后台下载、自动安装；`recent-projects.json`：最近工程与置顶；以及欢迎页、标记保留策略、Agent 钩子、发布草稿、模板交接等 | 属于个人，所有工程和 Studio Home 共用 |
| `~/.mh` | 登录信息（`auth`）、使用统计队列与选择（`telemetry`）、设备素材库（`device-assets`） | 属于个人；可分别用 `MH_AUTH_DIR`、`MH_TELEMETRY_DATA_DIR`、`MH_DEVICE_LIBRARY_PATH` 覆盖 |
| macOS `~/Library/Application Support/mh` | `daemon`：端口、注册与预览缓存；`updates`：按安装区分的更新源（`channel.json`）、下载候选与更新结果；`bridge`：达芬奇组件 | 本机宿主状态，可以重建；更新源跟随具体安装 |
| 工程内 `.mh/` | 会话、写入锁、导出状态、恢复点、历史、Checkpoint 等运行状态 | 只在本机有效，不进入 Git 与 `.vmg` |

设置了 `MH_DAEMON_DIR` 的隔离宿主（测试、沙盒）在自己的目录里保存最近工程；设置了 `MH_SOFTWARE_UPDATE_DIR` 的隔离更新目录保存自己的更新开关。

在线 Studio 没有本地宿主，界面语言和键盘快捷键保存在当前浏览器中。
