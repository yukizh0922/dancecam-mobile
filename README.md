# DanceCam Mobile V1.0 beta

免费静态手机网页应用。所有舞蹈视频在设备浏览器内处理，代码没有上传视频或发送人物识别结果的接口。AI 初次使用需联网加载 MediaPipe Tasks Vision 0.10.14 运行库、WASM 和 Pose Landmarker Lite 模型；未内置模型，断网时可尝试手动模式。该版本不是原生 iOS App，也没有专业人物 ReID 模型。

## 推荐：部署成 iPhone 网页应用（免费 GitHub Pages）

1. 解压 `DanceCam_Mobile_V1.0.zip`，确认文件夹内有 `index.html`、`app.js`、`style.css`、`manifest.webmanifest`、`sw.js`、两个 PNG 图标。
2. 登录 GitHub（https://github.com），创建一个 Public repository，例如 `dancecam-mobile`。公开的是源代码，不是你导入的视频。不要把舞蹈视频或其他私人文件上传到 GitHub。
3. 将解压后的文件（不是 ZIP 本身，也不是外层文件夹）上传到仓库根目录，commit。
4. Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: main，/ (root) → Save。GitHub Pages 会显示该项目实际网址。
5. 用 iPhone 的 Safari 打开该网址，分享菜单 → 添加到主屏幕 → 作为网页 App 打开（如果有此选项）。点击桌面图标即可打开。
6. 首次打开、首次 AI 分析时需要联网。网络受限或模型无法下载时可先使用手动关键帧。只有 HTTPS 部署才会注册 Service Worker；它仅缓存应用壳，不保证离线 AI。

GitHub Pages 官方参考：https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site
苹果官方说明：https://support.apple.com/guide/iphone/bookmark-a-website-iph42ab2f3a7/ios

## 不创建 GitHub 仓库：在 Mac 和手机同一 Wi-Fi 上试用

1. 在 Mac 解压，打开终端，输入 `cd `（带空格），将解压后的文件夹拖入终端，回车。
2. 运行 `python3 -m http.server 8000 --bind 0.0.0.0`（需已安装 Python 3）。
3. 在 Mac 系统设置 → Wi-Fi → 当前网络详情中查看 Mac 的局域网 IPv4。iPhone Safari 打开 `http://Mac的局域网IP:8000`（替换成实际数字）。Mac 和手机必须在同一局域网，且防火墙允许连接。此方式无需上传代码到公网，但 Mac 必须保持开机，HTTP 下部分分享及安装功能可能受限；不要在不可信的公共 Wi-Fi 上运行此服务器。按 Ctrl+C 停止。

## 使用顺序

- 从相册选择视频，建议首次测试 15–30 秒、1080P、H.264 MP4（MOV 取决于浏览器解码能力）。
- 找到本人清晰可见的一帧，按「AI 识别此帧」，点击自己的人物框，然后「AI 自动追踪」。也可先点选手动中心，直接使用 AI 自动追踪来尝试关联目标。
- AI 自动分析每秒 3/5/8 个采样帧，使用多人体姿态框、位置/速度/服装色彩直方图进行关联。短时丢失采用插值；不保证在遮挡、换位、相似服装或镜像中保持正确身份。
- 预览检查，若跟错人物，拖到错误时间，点击「AI 识别此帧」并选中本人，或手动点选，添加纠偏关键帧；再按 AI 自动追踪。旧轨迹会被清除。每个关键帧旁 × 可删除。
- 不用 AI：选择「手动选点」，在多个时间点点击身体中心（人物高度滑杆可调整估算大小）；选择「仅用手动关键帧」，轨迹按时间插值。只有一个点时即固定跟拍位置。
- 选择 9:16 / 3:4 / 1:1 / 16:9、固定/平滑/动态跟随、留白、平滑程度。导出前预览。若原始构图不足以容纳手脚，请切换较宽的比例或固定构图；严格竖屏不可能容纳所有横向运动。
- 首次建议 720P（短边 720 px；9:16 输出 720×1280）。保留原音频选项开启。导出按原片播放速度实时录制，目标 30fps；保持 Safari 前台、不要锁屏。输出优先 MP4，浏览器不支持时使用 WebM；编码由浏览器决定。点击「分享 / 存储视频」，若分享面板支持「存储视频」即可进相册，否则下载到文件并尝试打开。输出分辨率不代表实际细节增加。

## 已完成的验证与限制

- JavaScript 和 Service Worker 语法检查通过。
- 桌面 Chromium 手机尺寸视口：使用 3 秒合成带音频视频，验证导入、手动选点、轨迹生成、9:16 导出、文件下载。ffprobe 验证输出 720×1280，音视频轨均存在，时长约 3.04 秒。该测试环境实际生成 VP9/Opus MP4，iPhone 相册兼容性仍需真机检查；Safari 通常使用 H.264/AAC，应用优先请求该组合。
- 测试环境不能下载 CDN/模型，AI 推理未进行端到端验证；未进行 iPhone Safari、相册存储、PWA 安装或长视频压力测试。
- 此版本为初期 Beta，不应承诺专业追踪软件的准确度。导出为实时 Canvas/MediaRecorder 合成，而非逐帧无损重新编码，可能出现掉帧、音画偏差；需检查成片。原视频保留不变。没有云存储、账户登录、数据分析 SDK 或上传代码。第三方 CDN 能获取常规下载请求元数据。

## 技术来源

- MediaPipe Pose Landmarker: https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker/web_js
- WebKit MediaRecorder: https://webkit.org/blog/11353/
- 应用使用 HTML、CSS、原生 JavaScript、Canvas、Web Audio、MediaRecorder。未打包第三方模型权重；其许可与使用条件以第三方项目为准。
