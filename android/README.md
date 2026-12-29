# StudioWire Android

支持 Android 8.0 及以上。应用跟随设备首选语言，中文环境统一显示简体中文，其他语言默认显示英文。所有页面使用 Jetpack Compose。聊天正文由原生 TextView 通过 Markwon 和 JLatexMath 渲染 Markdown、表格与公式。应用直接访问 Hub 的账号、节点和工作室 API，前台按工作室版本号刷新消息，切到后台后停止轮询。

- 首页可添加和切换节点、创建和打开工作室。点聊天侧边栏左下角的节点名可展开菜单，切换节点后在侧栏选择工作室。「控制台」显示账号头像、名称、邮箱和节点在线状态，资料会在 Google 登录时刷新。移除节点前会再次确认。点聊天页右上角「⋯」→「管理」可改名、查看会话 ID 和管理成员。归档后可查看历史记录或永久删除。
- 首页和侧栏按待回答、投递异常、工作中、成员异常、未读的顺序显示一个状态图标，已读位置通过节点同步。前台有 Agent 工作或刚发消息、回应问题时每 1.5 秒刷新列表，空闲时每 4.5 秒刷新。列表无变化时只接收摘要。旧版节点或 Hub 暂不支持已读同步时，应用在本机记录已读位置。
- 聊天标题栏头像显示各 Agent 的实时状态，点击头像即可提及该成员。Codex 等待输入时会显示琥珀色标记。点击输入框上方的提示条可展开问题，收起后保留当前工作室内的草稿。审批和敏感请求仅提示去桌面端处理。
- 点按消息中的本地文件链接会打开原生文件预览，支持文本与代码、Markdown、带浮动选区操作的沙箱 HTML、图片区域批注与视频时间点批注，保存的文件批注会加入当前工作室草稿并随下一条消息发送。
- 在支持预测性返回的 Android 14 及以上设备上，从屏幕任一侧内滑可预览上一页，滑回边缘可取消。聊天页、控制台、工作室编辑页、全屏阅读和图片预览均支持该手势。侧栏打开时先收起侧栏。系统返回键仍可直接返回。
- 在消息或文件详情的「⋯」菜单点「Pin」，即可从聊天右上角的书签抽屉再次打开。抽屉最多同时显示五项，可滚动或收起。进入「管理」→「Pin」可拖动排序或移除。归档后仍可打开书签。
- 双击消息气泡可全屏阅读完整内容和附图，点「复制」复制原文。点右上角关闭或使用系统返回键回到聊天。单击图片可预览，预览中双击或双指缩放。
- 全屏阅读时长按选词，拖动手柄调整范围。「全选、复制、评论」浮条优先显示在选区上方，上方空间不足时移到下方。点「评论」后在底部填写内容。保存后点黄色下划线可查看或删除，公式和表格可切换到「原文」选取。返回聊天，点输入框的「N 条评论」核对或移除本次附件。直接发送或同时附上正文、图片，收件人沿用当前 @。关闭工作室后批注保留，可从原文重新添加到输入框。
- 输入框自动增高至五行，右上角可展开。每条消息最多添加 9 张图片，支持粘贴、选取、左右滑动和点按预览。单独提及一位成员时按账号、节点和工作室记忆收件人。点回形针旁的橡皮擦，在浮窗中确认后会清空正文、附件和待发送评论，同时清除记住的收件人。已保存的评论会留在原处。退出工作室会清空草稿。
- Google 登录使用系统浏览器。应用生成一次性验证值，Hub 完成 Google 授权后通过 `studiowire://login` 返回临时码。只有持有验证值的应用可以兑换登录会话。备用方式是在登录页填写邮箱和 Hub 生成的一次性登录码。
- 登录页和控制台都可以点 Hub 地址，选择已有配置或点「添加配置」。点配置右侧的齿轮可编辑名称、修改地址或移除配置。连接失败时仍可切换。默认连接[官方 Hub](https://console.sophist.dev/)，自托管地址使用 HTTPS，可带端口，例如 `https://hub.example.com:12345`。
- 应用会记住上次选中的配置。每个 Hub 地址保留一份登录态，切换后可继续使用未过期的会话。改名保留登录，换地址或移除配置会清除本机上原地址的登录信息。退出登录只影响当前 Hub。登录态保存在应用私有目录，旧版默认 Hub 的登录态在升级后沿用。

控制台底部有「退出登录」按钮，确认当前账号后退出。按钮下方显示应用版本号和构建时的 Git 短提交号。Android 目录有未提交的改动时，提交号带有 `-dirty` 后缀。缺少 Git 信息时显示「—」。

工具栏图标与 Web 端共用 Lucide SVG 路径。原生矢量资源已随源码提交，正常构建无需 Node.js。更新图标时，先在 `web/` 运行 `npm ci`，再在 `android/` 运行 `uv run sync_icons.py`。

配置 Android SDK 35 和 JDK 17 或更新版本，在本目录执行以下命令。可选的 `-PstudioHub=https://hub.example.com:12345` 只改变初始默认地址。用户可以直接在 App 中配置自己的 Hub。

```sh
./gradlew testDebugUnitTest lintDebug
./gradlew assembleDebug
./gradlew assembleRelease
```

在独立模拟器运行 `ViewerBehaviorTest` 时，给调试构建加 `-PtestCleartext=true` 以连接测试用的本地 HTTP 服务。将模拟器开发者选项中的「窗口动画缩放」设为关闭，避免窗口淡入影响顶栏首帧的像素断言。

**真机安全红线：**严禁运行 `connectedDebugAndroidTest` / `connectedAndroidTest`，Gradle 会连接所有在线 ADB 设备并可能在测试后卸载真机上的应用；UI 测试只构建 APK（`./gradlew -PtestCleartext=true :app:assembleDebug :app:assembleDebugAndroidTest`），并用 `adb -s emulator-5554 install -r ...` 安装到指定模拟器后执行 `adb -s emulator-5554 shell am instrument -w -e class com.studiowire.app.ViewerBehaviorTest com.studiowire.app.test/androidx.test.runner.AndroidJUnitRunner`。未经用户要求，绝不对非 `emulator-*` 真机执行 install / uninstall / instrument。

Release 产物在 `app/build/outputs/apk/release/app-release-unsigned.apk`。使用 Android SDK 的 `apksigner sign` 签名并以 `apksigner verify` 检查。后续覆盖安装使用同一把签名密钥并递增 versionCode。签名密钥和口令保存在仓库外。
