# StudioWire Android

支持 Android 8.0 及以上。应用跟随设备首选语言，中文环境统一显示简体中文，其他语言默认显示英文。所有页面使用 Jetpack Compose。聊天正文由原生 TextView 通过 Markwon 和 JLatexMath 渲染 Markdown、表格与公式。应用直接访问 Hub 的账号、节点和工作室 API，前台按工作室版本号刷新消息，切到后台后停止轮询。

- 首页可添加和切换节点、创建和打开工作室。点聊天侧边栏左下角的节点名可展开菜单，切换节点后在侧栏选择工作室。「控制台」显示账号头像、名称、邮箱和节点在线状态，资料会在 Google 登录时刷新。移除节点前会再次确认。点聊天页右上角「⋯」→「管理」可改名、查看会话 ID 和管理成员。归档后可查看历史记录或永久删除。
- 在支持预测性返回的 Android 14 及以上设备上，从屏幕任一侧内滑可预览上一页，滑回边缘可取消。聊天页、控制台、工作室编辑页、全屏阅读和图片预览均支持该手势。侧栏打开时先收起侧栏。系统返回键仍可直接返回。
- 双击消息气泡可全屏阅读完整内容和附图，点「复制」复制原文。点右上角关闭或使用系统返回键回到聊天。单击图片可预览，预览中双击或双指缩放。
- 全屏阅读时长按选词，拖动手柄调整范围。「全选、复制、评论」浮条优先显示在选区上方，上方空间不足时移到下方。点「评论」后在底部填写内容。保存后点黄色下划线可查看或删除，公式和表格可切换到「原文」选取。返回聊天，点输入框的「N 条评论」核对或移除本次附件。直接发送或同时附上正文、图片，收件人沿用当前 @。关闭工作室后批注保留，可从原文重新添加到输入框。
- 输入框自动增高至五行，右上角可展开。每条消息最多添加 9 张图片，支持粘贴、选取、左右滑动和点按预览。单独提及一位成员时按账号、节点和工作室记忆收件人。退出工作室会清空草稿。
- Google 登录使用系统浏览器。应用生成一次性验证值，Hub 完成 Google 授权后通过 `studiowire://login` 返回临时码。只有持有验证值的应用可以兑换登录会话。备用方式是在登录页填写邮箱和 Hub 生成的一次性登录码。
- 登录态保存在应用私有目录，按 Hub 地址隔离。首次从 1.0.x 升级时通过 CookieManager 迁移旧登录态，后续请求直接使用原生 HTTP 客户端。

控制台底部有「退出登录」按钮，确认当前账号后退出。按钮下方显示应用版本号和构建时的 Git 短提交号。Android 目录有未提交的改动时，提交号带有 `-dirty` 后缀。缺少 Git 信息时显示「—」。

工具栏图标与 Web 端共用 Lucide SVG 路径。原生矢量资源已随源码提交，正常构建无需 Node.js。更新图标时，先在 `web/` 运行 `npm ci`，再在 `android/` 运行 `uv run sync_icons.py`。

默认安装包连接 [console.sophist.dev](https://console.sophist.dev/)。切换 Hub 后需要重新登录，节点仍归各自的 Hub 管理。配置 Android SDK 35 和 JDK 17 或更新版本，在本目录执行以下命令。自行部署时指定与服务器一致的 HTTPS 来源，末尾不带斜线。

```sh
./gradlew testDebugUnitTest lintDebug
./gradlew -PstudioHub=https://hub.example.com:12345 assembleDebug
./gradlew -PstudioHub=https://hub.example.com:12345 assembleRelease
```

Release 产物在 `app/build/outputs/apk/release/app-release-unsigned.apk`。使用 Android SDK 的 `apksigner sign` 签名并以 `apksigner verify` 检查。后续覆盖安装使用同一把签名密钥并递增 versionCode。签名密钥和口令保存在仓库外。
