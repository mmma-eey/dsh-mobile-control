# 第三方声明

本仓库自行维护的代码使用 [MIT License](LICENSE)。第三方代码继续适用各自许可证。

- 浏览器端内置 markdown-it 和 highlight.js。原许可证在
  [markdown-it.LICENSE](public/vendor/markdown-it.LICENSE) 和
  [highlight.LICENSE](public/vendor/highlight.LICENSE)。
- 界面沿用 DeepSeek Harness 的部分样式和界面约定。上游以 MIT 发布，版权和完整许可见
  [DeepSeek Harness 许可](licenses/DeepSeek-Harness-MIT.txt)。
- Android 使用 AndroidX WebKit，并通过 Go 桥嵌入 Tailscale。Go 桥依赖版本在
  [go.mod](android/tailscale/go.mod) 和 [go.sum](android/tailscale/go.sum)。
  随发布 APK 提供的许可声明在
  [Android third-party notices](android/app/src/main/assets/THIRD_PARTY_NOTICES.txt)。
- DeepSeek Harness 和 Tailscale 是第三方产品。本插件为独立项目。
