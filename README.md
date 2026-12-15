<div align="center">

# CineVault · 私人局域网影院

**以 Jellyfin 为无头媒体引擎的现代私人影院前端与隐私安全 BFF**  
*Self-hosted LAN cinema frontend & privacy-first BFF for Jellyfin — featuring full-site auth, PIN-locked Vault, auto series grouping, playback history, timestamp bookmarks, and mobile orientation lock.*

[![Platform](https://img.shields.io/badge/终端-PC%20%2F%20Mac%20%2F%20iOS%20%2F%20Android%20PWA-0ea5e9)](#快速开始)
[![Backend](https://img.shields.io/badge/媒体引擎-Jellyfin%2012.x-6366f1)](#架构设计)
[![Stack](https://img.shields.io/badge/技术栈-Node.js%20%2B%20React%20%2B%20HLS.js-10b981)](#架构设计)
[![License](https://img.shields.io/badge/License-MIT-64748b)](LICENSE)

[界面预览](#界面预览) · [核心特性](#核心特性) · [架构设计](#架构设计) · [快速开始](#快速开始) · [环境变量](#环境变量说明) · [开源与署名](#开源与署名)

</div>

---

保留 **Jellyfin** 强大的 TMDB 元数据刮削、FFmpeg / GPU 硬件转码与播放进度内核，用极简零依赖的 **Node.js BFF + React 影院前端** 彻底替代原生粗糙界面，并提供真正服务端隔离的账号门禁与 PIN 码私密保险箱。  
打开手机、iPad、Mac 浏览器即可直连 PC 片库，支持添加到桌面作为独立 PWA 使用。

**作者：Wayne Wang（GitHub：[@jerrykimo](https://github.com/jerrykimo)）**

---

## 界面预览

### 影院精选 · 剧集自动聚合与海报墙
首页自动区分 **剧集系列** 与 **精选电影**，直接呈现 TMDB 中文简介、评分、年份、分辨率与 HDR/音频编码徽标。

<p align="center">
  <img src="docs/screenshot-home.png" alt="CineVault 影院精选主页" width="840" />
</p>

### 剧集系列抽屉 · 自动分季与单集进度
自动识别磁盘上分散的 `SxxEyy` 文件及同系列子目录（无需重命名原文件），聚合为多季选集面板。

<p align="center">
  <img src="docs/screenshot-series.png" alt="CineVault 剧集选集抽屉" width="840" />
</p>

### 影院播放器 · 4K 硬解、书签与移动端旋转锁定
支持 `HLS.js` 自适应转码与原画直连切换、音轨/字幕选择、时间点书签，以及专为手机/平板卧床观影设计的 **临时方向锁定 / 90° 画面旋转**。

<p align="center">
  <img src="docs/screenshot-player.png" alt="CineVault 4K 播放器与控制栏" width="840" />
</p>

### 双重门禁 · 全站登录与私密保险箱
未解锁状态下，受保护目录与锁定条目在 BFF 服务端接口层直接拦截（`403`），海报、搜索、历史与流媒体链接全部彻底隐身。

<p align="center">
  <img src="docs/screenshot-login.png" alt="CineVault 全站登录门禁" width="415" />
  <img src="docs/screenshot-vault.png" alt="CineVault 私密保险箱 PIN 解锁" width="415" />
</p>

---

## 核心特性

- **全站访问门禁 + 私密保险箱（双重隔离）**
  - **全站门禁**：打开影院需登录验证，基于 `scrypt` 密码哈希与 `HttpOnly` HMAC 签名 Cookie（支持界面内修改密码与退出登录，防爆破冷却）。
  - **独立保险箱**：支持配置独立私密媒体目录（`PRIVATE_MEDIA_DIR`）以及界面上一键对任意单个视频或文件夹加锁（🔒）；未解锁 PIN 前，所有列表、搜索、图片代理与视频流接口均在服务端严格隐藏并拒绝访问（`403`）。
- **剧集自动聚合 & 电影墙净化**
  - 自动解析 `SxxEyy` 与子目录分季，将散落在下载目录里的多季剧集整理为完整的「剧集系列」卡片与分季选集抽屉；
  - 自动按文件体积/时长区分正片与零碎片段（支持通过 `HIDE_MOVIE_PATTERNS` 屏蔽课程/教程目录，保留在「文件夹」视图查看）。
- **真实磁盘文件夹浏览**
  - 「文件夹」标签页直接映射物理硬盘层级，不丢失子目录结构，并关联 Jellyfin 视频 ID 实现一键播放与整目录加锁。
- **播放历史 & 时间点书签**
  - 自动记忆最近播放记录（支持单条删除/清空，保险箱上锁时自动隐藏私密记录）；
  - 播放中可随时标记「时间点书签」并在详情页一键跳转续播。
- **移动端临时锁定旋转（兼容 iOS Safari & Android）**
  - 播放器内置 **「锁方向」（横屏/竖屏）** 与 **「旋转 90°」** 按钮，退出播放自动恢复系统默认；在不支持 `screen.orientation.lock()` 的 iPhone/iPad Safari 上自动启用全屏 CSS 视口旋转兜底。
- **局域网 & 远程私网零折腾**
  - 内置静态资源服务与 Jellyfin 反向代理，整个服务仅暴露单一端口（默认 `8098`），同 Wi-Fi 或通过 Tailscale / WireGuard 即可跨设备即开即看。

---

## 架构设计

```text
手机 / iPad / Mac 浏览器 (PWA)
          │  HTTP :8098 (单一端口 · Cookie 鉴权)
          ▼
┌─────────────────────────────────────────┐
│  CineVault BFF (Node.js server.mjs)     │
│  ├─ 全站登录态校验 (auth.json)          │
│  ├─ 保险箱 PIN 校验与 403 拦截          │
│  ├─ 剧集系列聚合 / 磁盘目录映射         │
│  ├─ 播放历史 / 书签持久化               │
│  └─ Jellyfin API & HLS 流媒体代理       │
└─────────────────────────────────────────┘
          │  127.0.0.1 :8096 (仅本机回环)
          ▼
   Jellyfin Server (无头媒体引擎)
   ├─ TMDB 元数据 / 海报 / 评分刮削
   └─ FFmpeg + GPU 硬解转码 (NVENC/QSV)
```

---

## 快速开始

### 前置要求

- **Node.js 18+**（推荐 Node 20+）
- 本地已运行并完成初始化的 **Jellyfin Server**（建议开启硬件加速转码）

### 1. 克隆并安装依赖

```bash
git clone https://github.com/jerrykimo/cinevault.git
cd cinevault
npm install
```

### 2. 配置环境变量

复制 `.env.example` 为 `.env`，填入你的本地 Jellyfin 地址与账号信息：

```bash
cp .env.example .env
```

编辑 `.env`：

```ini
PORT=8098
JELLYFIN_URL=http://127.0.0.1:8096
JELLYFIN_USER=your_jellyfin_username
JELLYFIN_PASS=your_jellyfin_password

# 可选：指定一个专门存放私密内容的磁盘目录（未解锁保险箱时彻底隐藏）
# PRIVATE_MEDIA_DIR=D:\Media\Private
```

### 3. 构建前端并启动服务

```bash
npm run build
npm start
```

启动后访问 `http://127.0.0.1:8098`（或局域网 IP `http://<你的PC局域网IP>:8098`）：
- 首次启动默认登录账号 `admin`，默认密码 `8888`，默认保险箱 PIN `8888`（均可在界面内直接修改，也可通过 `.env` 自定义首次初始值）。
- 如需局域网其他设备访问，Windows 请放行 `TCP 8098` 入站规则（可参考根目录 `allow-firewall.ps1`）。

### 开发模式

```bash
# 终端 1：启动后端 BFF (:8098)
npm start

# 终端 2：启动 Vite 前端热更新 (:5173，自动代理到 :8098)
npm run dev
```

---

## 环境变量说明

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8098` | CineVault Web 与 API 服务监听端口 |
| `JELLYFIN_URL` | `http://127.0.0.1:8096` | 后端 Jellyfin 服务地址 |
| `JELLYFIN_USER` | *(必填)* | Jellyfin 后台管理员或媒体库访问用户名 |
| `JELLYFIN_PASS` | *(必填)* | 对应的 Jellyfin 密码 |
| `PRIVATE_MEDIA_DIR` | *(空)* | 独立私密媒体目录路径，配置后在未解锁保险箱时全面拦截隐藏 |
| `HIDE_MOVIE_PATTERNS` | *(空)* | 逗号分隔的正则关键字，命中路径的影片不出现在「精选影片」墙（保留在「文件夹」） |
| `CINEVAULT_DEFAULT_USER` | `admin` | 首次生成 `auth.json` 时的初始登录用户名 |
| `CINEVAULT_DEFAULT_PASS` | `8888` | 首次生成 `auth.json` 时的初始登录密码 |
| `CINEVAULT_DEFAULT_PIN` | `8888` | 首次生成 `vault.json` 时的初始保险箱 PIN 码 |

---

## 开源与署名

Copyright © 2026 **Wayne Wang（GitHub：@jerrykimo）**。

本项目采用 [MIT License](LICENSE) 开源。允许使用、修改和再分发（包括商业用途）；分发本项目或其重要组成部分时，必须保留上述版权署名与完整许可证声明。

如果这个项目帮到了你，欢迎点个 ⭐ Star 支持一下！
