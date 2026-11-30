# DSH 手机连接

在 Android 或手机浏览器上访问自己电脑上的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。按工作区查看会话和历史消息，在手机上新建会话、发送消息、停止生成。生成中的思考、工具状态和正文会实时更新。正文支持 Markdown、表格、代码高亮、行号和复制。

**首发版本 1.0.0** · **[下载 Android APK 和桌面插件包](https://github.com/mmma-eey/dsh-mobile-control/releases/tag/v1.0.0)** · **[MIT](LICENSE)**

这是面向单用户的独立社区插件。权限审批、模型切换和附件上传目前在桌面处理。手机要联网使用时，电脑、DSH 和手机连接服务都需保持运行。

## 组件与数据流

```mermaid
flowchart LR
    subgraph Desktop["Windows 电脑"]
        DSH["DeepSeek Harness 宿主"] <-->|"本机 RPC 与 WebSocket"| PL["Cordis 桌面插件"]
        UI["DSH 手机连接面板"] -->|"开关、查看配对码、轮换"| PL
        PL --- HTTP["HTTP API / SSE / 手机 Web 页面"]
        TS["私有 Tailscale Serve"] -->|"反代"| HTTP
    end
    subgraph Phone["手机"]
        APP["Android 壳与 WebView"]
        EMB["App 内嵌 Tailscale"]
        EXT["系统 Tailscale"]
        BR["手机浏览器"]
        APP --> EMB
        APP --> EXT
        BR --> EXT
    end
    EMB -->|"私有 HTTPS"| TS
    EXT -->|"私有 HTTPS"| TS
```

- `plugin.js` 将桌面按钮和监听器挂到 DSH。`client.js` 提供面板。默认业务入口在 Windows 本机 `127.0.0.1:4176`。
- `dsh.mjs` 通过 DSH 本机接口读取工作区、会话和事件，转发消息与停止请求。`server.mjs` 提供以 Cookie 授权的 HTTP API 和 SSE。手机与桌面之间的流式正文使用 SSE。
- `public/` 是 APK 和手机浏览器共用的界面。列表可先加载，Markdown 和语法高亮库在打开会话时加载。代码与表格在 WebView 中渲染。
- `android/` 是 Java WebView 壳。内嵌模式使用由 Go 编译的 Tailscale 桥，代理仅拨到当前选择的桌面地址。系统模式由 Android 上单独安装的 Tailscale 提供网络。APK 通过 HTTPS 从桌面加载页面，因此更新桌面插件也会更新手机端页面。

## Windows 桌面安装

开发与验证使用 DeepSeek Harness Desktop `0.2.2-rc.5`。插件需要访问宿主的本机 API，其他发行版本的接口兼容性需要逐版验证。Windows 上请准备 DSH 和 Tailscale。

1. 下载 Release 中的 `dsh-mobile-control-local-1.0.0.tgz`。
2. 在装有 `dsh` CLI 的 PowerShell 中，从安装包所在目录执行以下命令。已有旧版同名插件时，请先在 DSH 的插件管理中停用旧入口。

   ```powershell
   $bundle = (Resolve-Path '.\dsh-mobile-control-local-1.0.0.tgz').Path
   dsh plugin --profile desktop add "$bundle"
   ```

   已检出源码时，也可把上面的 `$bundle` 换成仓库的绝对目录。更新后重新打开 DSH，以便读取新的组合包。CLI 配置和本地包安装流程见 [DSH 官方打包文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)。
3. 在 DSH 侧栏或「更多」打开「手机连接」，点「开启连接」。本机预览可以先确认页面是否能打开。

正常情况下，插件会从 DSH 进程或常见 Windows 安装目录识别桌面位置。如果独立启动时未找到 DSH，可在同一个 PowerShell 窗口设置 `DSH_MOBILE_INSTALL_DIR` 为含 `DeepSeek Harness.exe` 的目录。该设置只存在于本机。`DSH_MOBILE_WORKSPACE` 可选，用于指定没有选择工作区时的新会话目录。未配置时，由宿主处理默认位置。

### DSH 组合包发布格式

仓库根目录就是插件包。`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`，补丁按包名 `dsh-mobile-control-local` 安装 Cordis 插件。`exports` 暴露服务端和客户端入口，`dsh.client` 声明桌面网页端加载方式。

本地打包可执行 `npm pack`。发布时把源码推到 GitHub，插件 `.tgz` 和 Android `.apk` 放在带版本标签的 Release。用户自身的 DSH profile 和登录配置应留在本机。

## 配对与日常使用

### 在电脑上配置私有 HTTPS

1. 在 Windows 安装并登录 [Tailscale](https://tailscale.com/download)。手机需加入同一 Tailnet，且 Tailnet 权限允许它访问这台电脑。
2. 在桌面「手机连接」面板按提示启用 Serve。若需要手动设置，可在有权限的 PowerShell 中执行以下命令。已配置其他 Serve 服务时，请先核对映射，选择空闲的私有 HTTPS 端口。

   ```powershell
   tailscale serve --bg http://127.0.0.1:4176
   tailscale serve status
   ```

3. 回到插件面板刷新状态。复制显示的私有 `https://…ts.net/` 地址，并通过桌面面板查看配对码。Serve 的 HTTPS 与权限配置见 [Tailscale Serve 文档](https://tailscale.com/docs/features/tailscale-serve)。

### 在手机上连接

1. 从 Release 下载并安装 `dsh-mobile-control-android-v1.0.0.apk`，在「连接设置」粘贴桌面显示的私有 HTTPS 地址。
2. 选一种接入方式。
   - **Tailscale（App 内连接）**在 App 中启动独立节点。首次使用按提示用同一 Tailnet 登录并授权。节点出错时可点「重试」，长按 App 标题查看诊断。
   - **Tailscale（系统连接）**使用手机上已安装的 Tailscale。先让系统客户端连接 Tailnet，再返回本 App。
   - **手机浏览器**也能使用。先接入系统 Tailscale，再打开同一个 HTTPS 地址。
3. 输入桌面显示的配对码。选择工作区中的会话，或通过工作区右侧的加号新建会话。

### 配对码与安全边界

- 配对码可授权读取工作区内容、发送指令和停止生成。仅给自己的设备使用。
- 保持 Serve 私有模式。不要使用 Tailscale Funnel 或公网反代暴露手机控制入口。
- 需要收回连接权限时，在对应入口点「换配对码」。旧配对码和旧会话 Cookie 会失效，已有实时连接会断开。新配对码只能从桌面面板查看。
- 桌面配对码与直连 CA 私钥由本机生成。默认数据目录为 `%LOCALAPPDATA%\DSH Mobile Control`。权限提示出现时，先核对目录位置，再从插件目录运行 `node direct.mjs --fix-acl`，并用 `node direct.mjs --check-acl` 验证。已有 Windows ACL 可在更改前用 `Get-Acl` 保存，并用 `Set-Acl` 恢复。
- Release APK 使用独立应用 ID `local.dsh.mobilecontrol.release`，可与开发版并存。它仅提供私有 Tailscale HTTPS；用户可自行构建支持 USB 或绑定自己电脑 CA 的版本。

## Android 源码构建

安装 Android SDK Platform 36、NDK `27.3.13750724`、JDK 和 Gradle 9.1。Android 工程以 Java 17 为源和目标级别。内嵌桥使用 [go.mod](android/tailscale/go.mod) 指定的 Go 版本和构建脚本固定的 gomobile 版本。Windows 上从仓库根目录执行。

```powershell
Push-Location .\android
try {
    .\tailscale\build.ps1
    gradle :app:assembleDebug
} finally {
    Pop-Location
}
```

NDK 位于自定义目录时，给脚本传入 `-NdkPath`。APK 和 AAR 会在本地生成。Debug 版本可在连接设置中使用「USB 测试」，电脑需先运行 `adb reverse tcp:4176 tcp:4176`。正式签名需要本机环境变量 `DSH_RELEASE_KEYSTORE` 与 `DSH_RELEASE_PASSWORD`，签名别名为 `dsh-mobile-control`。配置完成后可运行 `gradle :app:assembleRelease`。

### 可选的本地 IPv6 直连

IPv6 直连需要电脑有可用的全球 IPv6 地址、网络允许相应入站，并且客户端只信任自己电脑生成的 CA。不要把直连 APK 分发给其他电脑的使用者。若网络禁止入站，使用已授权的私有 Tailscale 通道。

1. 在仓库根目录运行 `New-Item -ItemType Directory -Force .\android\app\src\main\res\raw`。
2. 运行 `node direct.mjs .\android\app\src\main\res\raw\dsh_direct_ca.pem` 生成并只导出本机 CA 公有证书。文件默认被 Git 忽略。私钥留在插件数据目录。
3. 在本地 `android/app/src/main/res/xml/network_security.xml` 中，把 `base-config` 的系统锚改为 `@raw/dsh_direct_ca`，保留 `ts.net` 使用系统锚。构建并安装自己的 release APK。
4. 桌面开启「IPv6 直连」，把显示的 HTTPS 地址和独立直连配对码填入 App。电脑地址变动后需重启桌面直连入口，更新手机地址。

## 常见情况

- **手机列表一直不出现**　先检查桌面「手机连接」是否开启、电脑是否休眠、Tailnet 权限是否允许访问，以及 Serve 指向的端口是否正确。
- **App 内嵌方式超时**　可以重试或切到系统 Tailscale。证书告警需从连接地址和证书配置排查。
- **Windows 配对码或 CA 权限提示**　确认数据目录归当前 Windows 用户管理，按上面的 ACL 检查步骤修复。
- **桌面端口已占用**　独立服务与 DSH 插件默认用同一个端口。请只开启一种。源码库附有独立启动脚本，适用于已有 DSH 桌面并能解析宿主依赖的本地调试。

## 后续路线

- 验证通过 GitHub 或插件索引从远端安装。探索手机发起安装并由桌面确认。
- 增加多会话订阅管理。
- 增加任务完成通知及相应的通知权限、内容和静默设置。

## 许可证

项目代码使用 [MIT License](LICENSE)。Markdown、高亮、AndroidX、Tailscale 与其他依赖保留各自许可，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
