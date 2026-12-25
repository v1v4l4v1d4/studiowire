# StudioWire Hub

Hub 托管 HTTPS Dashboard，提供 Google 登录、一次性登录码与节点转发。浏览器和 Android 使用同一账号。Hub 终止 TLS，可以处理经过它的消息和图片，数据库只保留账号、登录会话摘要、临时码摘要和节点登记信息。工作室和消息历史由原节点保存，离线时无法读取。

## 部署

从仓库根目录执行 `./scripts/build.sh`。以专用系统用户在私有目录下运行以下命令。

```sh
umask 077
studiowire-hub -db hub.db allow owner@example.com
studiowire-hub -db hub.db -listen 0.0.0.0:12345 -origin https://hub.example.com:12345 \
  -cert /etc/studiowire/tls.crt -key /etc/studiowire/tls.key \
  -google /etc/studiowire/google.json -apk /opt/studiowire/StudioWire.apk
```

`-origin` 使用完整 HTTPS 来源，含非标准端口，末尾不带斜线。Google Cloud 中创建 Web 应用 OAuth 客户端，授权重定向 URI 填 `https://hub.example.com:12345/hub/google/callback`，域名和端口与部署一致。将 Google 下载的 JSON 存到受限配置目录。测试模式下添加测试用户。Hub 申请 `openid email`，验证 Google 邮箱与已登记的账号，首次登录绑定 Google 用户 ID。服务器需要访问 Google 的 token 和 userinfo 接口。

省略 `-google` 时只提供一次性登录码。省略 `-apk` 时隐藏下载入口。账号按邮箱隔离，管理命令使用与服务相同的数据库。临时码在 10 分钟内可用一次，登录会话保留 180 天。

```sh
# 备用登录码，在网页或应用中输入邮箱和码
studiowire-hub -db hub.db login owner@example.com
# 节点接入码
studiowire-hub -db hub.db node owner@example.com
```

## 节点

在 Dashboard 点击节点名称，再选「添加节点」。复制单次接入命令到目标机器。显示名称默认使用主机名，也可指定 `--name`。使用 `--token -` 可从标准输入读取接入码。

```sh
studiowire node join --hub https://hub.example.com:12345 --name desktop --token -
studiowire serve
```

运行中的服务会读取数据目录下的 `node.json` 并主动建立 WSS 连接。节点凭据文件权限为 0600。Hub 按账号校验节点所有权，只转发工作室、会话和媒体接口。公网只需开放 Hub。

从 Dashboard 移除节点会立即断开连接并撤销凭据。在机器上执行 `studiowire node leave` 可注销节点并清除本机绑定，适合在卸载前或重新接入时执行。单独停止服务只会显示离线，保留登记和本地工作室。
