# Social Image Downloader

一款轻量、无依赖的 Chrome (Manifest V3) 扩展，用于**精选下载 X (Twitter) 与 Instagram 帖子中的原图和视频**，并内置**自定义分类目录归档**与**本地离线图库查重/相似排序工具**。

---

## 核心特性

### 1. X (Twitter) & Instagram 原图/视频解析
- **X / Twitter**：支持标准推文、`mobile.x.com`、`/i/web/status/`、`/statuses/` 及纯数字推文 ID；优先请求 `api.fxtwitter.com`，失败自动回退 `api.vxtwitter.com`；自动改写为 `name=orig` 并保留 PNG/WebP/JPG 真实后缀；支持识别**引用推文（Quote Tweet）**媒体。
- **Instagram**：支持 `/p/`、`/reel/`、`/reels/`、`/tv/` 以及带用户名的 `/<username>/p/<code>/` 链接；4 级容错解析（内部 API → 帖子 HTML 内嵌 JSON → Embed 页 → `og:image` 封面兜底），支持多图轮播与高清视频。
- **安全边界**：解析与下载层均强制校验媒体域名白名单（仅允许 `pbs.twimg.com`、`video.twimg.com`、`*.cdninstagram.com`、`*.fbcdn.net` 的 HTTPS 链接）与图片/视频扩展名白名单，并对响应体与单帖媒体数量设上限保护。

### 2. 为「精选挑图」优化的交互体验
- **独立弹窗窗口**：点击外部不自动关闭，支持自由拉宽为多列网格。
- **当前页一键读取**：仅检查最近聚焦的普通窗口活动标签页，识别到 X / Instagram 帖子时一键填入解析。
- **大图灯箱 & 视频试看**：点击图片放大看原图细节，视频支持直接播放试看。
  - 快捷键：`← / →` 切图 · `1~9` 秒切分类 · `Space` 切换勾选 · `D` 单独下载 · `Esc` 关闭。
- **一键分类归档**：网格上方提供彩色快捷分类胶囊，一键把已选图片归入自定义文件夹（默认保存到 `Downloads/SocialImages/<分类>/`，也可在设置中切换为按平台分层）。
- **单张级下载去重 & 真实状态追踪**：监听 `chrome.downloads.onChanged`，仅在真正落盘后记录单张指纹；再次打开同一帖子时，已下过的图片自动标记「已下载」并取消勾选，避免重复保存；支持失败单项重试与历史回看。

### 3. 本地离线「图库整理」（查重 + 相似排序）
点击弹窗顶部 **「图库整理」** 即可在新标签页打开，基于浏览器 File System Access API，**100% 本地离线运算**：
- **精确查重 + 视觉相似聚类**：结合 `SHA-256`、`63 维归一化 2D-DCT 频域向量`、`64-bit dHash` 与 `4×4 空间色彩特征`，支持滑动调节相似度阈值实时分组，并自动标注每组分辨率最高/体积最大的「推荐保留」项。
- **安全清理**：支持一键选中低画质重复项，并安全移入根目录下的 `_重复待删` 文件夹（随时可找回），也支持二次确认永久删除；批量操作中途失败时精确同步磁盘状态并报告中断项。
- **相似图排到一起**：按聚类 + 贪心最近邻视觉链排序，支持一键写入 `S001_01_` 序号前缀（两阶段防覆盖、带中途失败自动回滚的安全重命名），在系统文件管理器按文件名排序时相似图片自动相邻；支持**一键撤销**与**清除前缀恢复原名**。

---

## 安装方法（Chrome / Edge）

### 方式一：从 Releases 下载压缩包（推荐）
1. 前往 [Releases 页面](https://github.com/Killersb44/social-image-downloader/releases/latest) 下载最新的 `social-image-downloader-v*.zip` 并解压到本地目录（例如 `D:\plugins\social-image-downloader`）。
2. 在浏览器地址栏打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）。
3. 开启右上角 **「开发者模式」**。
4. 点击 **「加载已解压的扩展程序」**，选择解压后的 `social-image-downloader` 目录即可。

### 方式二：克隆源码
```bash
git clone https://github.com/Killersb44/social-image-downloader.git
```
然后同样在浏览器扩展页开启「开发者模式」并加载项目目录。

---

## 文件结构

| 文件 | 说明 |
| --- | --- |
| `manifest.json` | Chrome Manifest V3 扩展清单 |
| `platforms.js` | X / Instagram 多级解析器、域名/扩展名白名单与响应体上限保护 |
| `background.js` | Service Worker：独立弹窗管理、下载校验追踪、历史与分类目录存储 |
| `popup.html` / `popup.css` / `popup.js` | 精选挑图弹窗、大图灯箱、快捷分类与历史抽屉 |
| `similarity.js` | 本地视觉指纹（2D-DCT / dHash / 色彩特征）、聚类与相似链排序算法 |
| `fs-ops.js` | 本地文件防覆盖重命名、安全复制与两阶段事务回滚模块 |
| `organizer.html` / `organizer.css` / `organizer.js` | 本地文件夹查重与相似排序整理台 |

---

## 隐私说明与风险提示

- **无作者服务器**：本扩展没有作者自建后端，**不会向作者上传任何用户数据**；下载历史与分类设置均仅保存在浏览器本地 `chrome.storage.local`。
- **X (Twitter) 解析的网络请求**：解析 X 推文时会向第三方公共接口 `api.fxtwitter.com`（失败回退 `api.vxtwitter.com`）发起请求，对方会收到推文 ID、你的公网 IP 及常规 HTTP 请求头；本扩展**不会**向第三方发送你的 X 或 Instagram Cookie。
- **Instagram 解析与登录态说明**：解析 Instagram 帖子时会直接请求 `instagram.com` 官方接口与页面，并携带浏览器现有的 Instagram 登录状态（Cookie），登录态仅发送给 `instagram.com` 官方域名，绝不发送给任何第三方。
- **本地图库整理**：仅在本地浏览器内存中读取你主动授权的文件夹，不产生任何网络请求。
- **平台风控与免责声明**：Instagram 解析依赖其内部 Web 接口与当前登录态，高频或大量请求可能触发平台风控，**可能导致账号限流或功能失效，请合理控制使用频率、风险自负**。请遵守 X (Twitter) 与 Instagram 的服务条款及相关版权规定，仅限个人合法学习与收藏用途。

## License

[MIT](./LICENSE)
