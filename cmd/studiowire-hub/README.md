# StudioWire Hub

Hub 托管 HTTPS Dashboard，提供 Google 登录、一次性登录码与节点转发。浏览器和 Android 使用同一账号。Hub 终止 TLS，可以处理经过它的消息和图片，数据库保留账号资料、登录会话摘要、临时码摘要和节点登记信息。工作室和消息历史由原节点保存，离线时无法读取。

## 部署

从仓库根目录执行 `./scripts/build.sh`。以专用系统用户在私有目录下运行以下命令。

```sh
umask 077
studiowire-hub -db hub.db allow owner@example.com
studiowire-hub -db hub.db -listen 0.0.0.0:12345 -origin https://hub.example.com:12345 \
  -cert /etc/studiowire/tls.crt -key /etc/studiowire/tls.key \
  -google /etc/studiowire/google.json -apk /opt/studiowire/StudioWire.apk
```

`-origin` 使用完整 HTTPS 来源，含非标准端口，末尾不带斜线。Google Cloud 中创建 Web 应用 OAuth 客户端，授权重定向 URI 填 `https://hub.example.com:12345/hub/google/callback`，域名和端口与部署一致。将 Google 下载的 JSON 存到受限配置目录。测试模式下添加测试用户。在「数据访问」中配置 `openid email profile`。服务器需要访问 Google 的 token 和 userinfo 接口。

首次登录绑定已验证的 Google 用户 ID 与邮箱。每次 Google 登录会刷新显示名称和头像。Hub 从 Google 下载头像，保存最长边 128 像素的缩略图，仅登录本人可读取。Google 访问令牌不落库。一次性登录码沿用已有资料，缺少资料时显示邮箱和首字母。

默认只允许预先登记的邮箱登录。对外开放时，给 `-google` 配合 `-google-signup`，Google 验证邮箱后即可创建新账号。已绑定的 Google 用户 ID 不能被同邮箱的另一账号覆盖。省略 `-google` 时只提供一次性登录码。省略 `-apk` 时隐藏下载入口。管理命令使用与服务相同的数据库。临时码在 10 分钟内可用一次，登录会话保留 180 天。

通过 Cloudflare Tunnel 部署时，让同机的 cloudflared 访问 `http://127.0.0.1:12345`。Hub 用 `-behind-tunnel -listen 127.0.0.1:12345 -origin https://console.example.com`，省略证书参数。该模式只接受回环地址和 HTTPS 公网来源。Cloudflare 允许 WebSocket，按响应头缓存 `/assets/`，对 `/hub/` 下的登录、消息和图片保留 `no-store`。Google 控制台和服务器上的客户端 JSON 都需包含完整回调地址 `https://console.example.com/hub/google/callback`。

```sh
# 备用登录码，在网页或应用中输入邮箱和码
studiowire-hub -db hub.db login owner@example.com
# 节点接入码
studiowire-hub -db hub.db node owner@example.com
```

## 节点

在已安装 StudioWire 的 Mac 上运行 `studiowire up --hub https://hub.example.com:12345`，登录浏览器并核对设备名后确认接入。Hub 预留节点，待发起请求的设备首次领取时才签发凭据，数据库只保存凭据摘要。接入请求 10 分钟内有效，领取前可在控制台移除节点以撤销授权。

也可以在控制台选择「添加节点」，复制带一次性接入码的命令。显示名称默认使用主机名，可指定 `--name`。使用 `--token -` 可从标准输入读取接入码。

```sh
studiowire node join --hub https://hub.example.com:12345 --name desktop --token -
studiowire serve
```

运行中的服务会读取数据目录下的 `node.json` 并主动建立 WSS 连接。节点凭据文件权限为 0600。Hub 按账号校验节点所有权，只转发工作室、会话和媒体接口。公网只需开放 Hub。

从 Dashboard 移除节点会立即断开连接并撤销凭据。在机器上执行 `studiowire node leave` 可注销节点并清除本机绑定，适合在卸载前或重新接入时执行。单独停止服务只会显示离线，保留登记和本地工作室。
