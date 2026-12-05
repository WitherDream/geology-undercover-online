# 地质卧底 · 谁是卧底 —— 联机版

各自设备操作的多人在线「谁是卧底」小游戏，词库为岩石学 / 矿物学 / 构造学专业词汇。
每人在自己手机上私密看词、匿名投票，房主控制流程。

## 文件结构
```
geology-undercover-online/
├── server.js          # Node + WebSocket 服务端（房间同步）
├── package.json       # 依赖：ws
├── render.yaml        # Render 一键部署配置
├── README.md
└── public/
    ├── index.html     # 手机端界面（单文件）
    └── words.js       # 共享词库（30 组专业词对）
```

## 方式一：本地局域网试玩（需要 Node.js）
1. 安装 Node.js：https://nodejs.org （LTS 版即可）
2. 在本目录打开命令行，执行：
   ```bash
   npm install
   npm start
   ```
3. 看到 `本机访问 http://localhost:3000` 后，让手机连**同一个 WiFi**，
   手机浏览器打开 `http://<你电脑的局域网IP>:3000`（例如 `http://192.168.1.5:3000`）。
   - 电脑局域网 IP 查看：命令行执行 `ipconfig`，找「IPv4 地址」。
4. 一台设备「创建房间」，其余设备输房间号加入。

## 方式二：部署到免费云端（公网随时玩，推荐）
以 **Render**（免费、支持 WebSocket）为例：
1. 注册 https://render.com （可用 GitHub 账号登录，免费，无需绑卡）。
2. 把本目录上传到你的 GitHub 仓库。
3. Render 控制台 → **New +** → **Blueprint**，选择该仓库，自动读取 `render.yaml` 部署。
   （或 **New + Web Service**，`Build Command` 填 `npm install`，`Start Command` 填 `npm start`。）
4. 部署完成后得到一个 `https://xxx.onrender.com` 地址，把链接发给朋友即可组局。

> 提示：Render 免费版闲置约 15 分钟后会休眠，首次打开可能需等 30~60 秒唤醒，属正常现象。
> 其他可选免费托管：Glitch、Cyclic、Railway。

## 玩法
1. 房主「创建房间」，把链接/房间号发给朋友（朋友扫码或输房间号加入）。
2. 每人填昵称加入，房主选词库范围、卧底人数后「开始游戏」。
3. 每人私密看到自己的词 → 依次描述 → 各自手机上匿名投票 → 揭晓。
4. 卧底全部出局则平民胜；卧底存活到「卧底数 ≥ 平民数」则卧底胜。
