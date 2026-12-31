---
name: "ot-mon"
description: "网心云监控台的双主题界面，突出等宽读数、线路状态与可对照的时间序列。"
colors:
  background: "#f8fafc"
  foreground: "#0f172a"
  card: "#ffffff"
  card-foreground: "#0f172a"
  popover: "#ffffff"
  popover-foreground: "#0f172a"
  primary: "#0f172a"
  primary-foreground: "#f8fafc"
  secondary: "#f1f5f9"
  secondary-foreground: "#0f172a"
  muted: "#f1f5f9"
  muted-foreground: "#52637a"
  accent: "#f1f5f9"
  accent-foreground: "#0f172a"
  destructive-text: "#a61717"
  warning-text: "#853b0b"
  success-text: "#046346"
  destructive: "#dc2626"
  destructive-foreground: "#ffffff"
  success: "#059669"
  success-foreground: "#ffffff"
  warning: "#b45309"
  warning-foreground: "#ffffff"
  border: "#e2e8f0"
  input: "#e2e8f0"
  ring: "#64748b"
  series-accent: "#059669"
  series-accent-label: "#047857"
  series-ink: "#475569"
  series-ink-label: "#334155"
  series-blue: "#2563eb"
  series-blue-label: "#1d4ed8"
  dark-background: "#090b10"
  dark-foreground: "#f1f5f9"
  dark-card: "#11151d"
  dark-card-foreground: "#f1f5f9"
  dark-popover: "#11151d"
  dark-popover-foreground: "#f1f5f9"
  dark-primary: "#f1f5f9"
  dark-primary-foreground: "#0f172a"
  dark-secondary: "#1a202c"
  dark-secondary-foreground: "#f1f5f9"
  dark-muted: "#1a202c"
  dark-muted-foreground: "#94a3b8"
  dark-accent: "#1a202c"
  dark-accent-foreground: "#f1f5f9"
  dark-destructive-text: "#fca5a5"
  dark-warning-text: "#fcd34d"
  dark-success-text: "#6ee7b7"
  dark-destructive: "#ef4444"
  dark-destructive-foreground: "#ffffff"
  dark-success: "#34d399"
  dark-success-foreground: "#022c22"
  dark-warning: "#fbbf24"
  dark-warning-foreground: "#1c1917"
  dark-border: "#1f2735"
  dark-input: "#263042"
  dark-ring: "#94a3b8"
  dark-series-accent: "#34d399"
  dark-series-accent-label: "#6ee7b7"
  dark-series-ink: "#94a3b8"
  dark-series-ink-label: "#cbd5e1"
  dark-series-blue: "#60a5fa"
  dark-series-blue-label: "#93c5fd"
typography:
  headline:
    fontFamily: "Geist"
    fontSize: "1.875rem"
    fontWeight: 600
    lineHeight: "2.25rem"
    letterSpacing: "-0.025em"
  metric:
    fontFamily: "Geist Mono"
    fontSize: "1.875rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Geist"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: "1.5rem"
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Geist"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: "1.25rem"
  control:
    fontFamily: "Geist"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: "1.25rem"
  label:
    fontFamily: "Geist"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: "1rem"
    letterSpacing: "0.05em"
  reading:
    fontFamily: "Geist Mono"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: "1rem"
  axis:
    fontFamily: "Geist Mono"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  xs: "0.125rem"
  sm: "0.25rem"
  md: "0.375rem"
  lg: "0.5rem"
  xl: "0.75rem"
spacing:
  "0.5": "0.125rem"
  "1": "0.25rem"
  "1.5": "0.375rem"
  "2": "0.5rem"
  "2.5": "0.625rem"
  "3": "0.75rem"
  "4": "1rem"
  "5": "1.25rem"
  "6": "1.5rem"
  "8": "2rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
    typography: "{typography.control}"
    height: "2.25rem"
    padding: "0.5rem 1rem"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.destructive-foreground}"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
  button-ghost:
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
  button-link:
    textColor: "{colors.primary}"
    rounded: "{rounded.md}"
  token-input:
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "2.25rem"
    padding: "0.25rem 0.75rem"
    width: "100%"
  device-tab:
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.md}"
    typography: "{typography.body}"
    padding: "0.375rem 0.625rem"
  device-tab-active:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    typography: "{typography.control}"
  range-item:
    backgroundColor: "{colors.card}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.reading}"
    height: "2rem"
    padding: "0 0.625rem"
  range-item-selected:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-foreground}"
  line-badge:
    textColor: "{colors.success-text}"
    rounded: "{rounded.md}"
    padding: "0.125rem 0.5rem"
  metric-card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.card-foreground}"
    rounded: "{rounded.xl}"
    padding: "0"
  speed-card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.card-foreground}"
    rounded: "{rounded.xl}"
    padding: "1.5rem 0"
  chart-tooltip:
    backgroundColor: "{colors.popover}"
    textColor: "{colors.popover-foreground}"
    rounded: "{rounded.md}"
    width: "13rem"
    padding: "0.5rem 0.625rem"
---

# Design System: ot-mon

## Overview

**Creative North Star: "网心云监控台"**

冷静、清晰、克制。数字醒目，控件安静，异常容易发现。看完当前读数，沿时间轴核对曲线、采样缺口和重拨标记。刷新时保持读数位置稳定。

边界清楚、轻微分层，控件紧凑而安静。浅色与深色共用信息层级。避免霓虹大屏、发光曲线、装饰性渐变、营销式大标题和大片留白。

**Key Characteristics:**

- 等宽读数与较小的单位共用基线。
- 实线表示采样走势，虚线表示均值，斜纹标出采样缺口。
- 细边框区分常驻内容，浮层用更清晰的阴影标示前后关系。

## Colors

冷灰底色承托三种数据色。文档用 `dark-` 前缀列出深色值。两个主题在[全局样式](web/src/app/globals.css)中共用变量名，由根元素 `data-theme` 切换。例如 `series-ink` 与 `dark-series-ink` 都对应 `--series-ink`。

### Primary

登录和管理用 `primary`，浅色时为深墨色，深色时为灰白色。悬停和选中底色用中性的 `accent`。

| 图表色 | 浅色 / 深色 | 用途 | 曲线宽度 |
| --- | --- | --- | --- |
| 翡翠绿 `series-accent` | #059669 / #34d399 | 上传、CPU、内存、磁盘读取与空间 | 1.75px |
| 板岩灰 `series-ink` | #475569 / #94a3b8 | 下载、磁盘写入与 I/O 利用率 | 1.25px |
| 信号蓝 `series-blue` | #2563eb / #60a5fa | 重拨标记、磁盘服务时间 | 1.5px |

**The Series Color Rule.** 曲线和图例共享系列色，彩色读数取对应的 `-label` 色。上传用 `series-accent`，已连接用 `success`，即使同色也各自引用。

### Neutral

页面、卡片、浮层各用 `background`、`card`、`popover`。正文用 `foreground`，单位、刻度和说明用 `muted-foreground`。深色下输入边线略亮于普通边线。

### Status

已连接、已上传使用绿色，连接中、缺报和仅采样使用琥珀色，断开、重拨失败和输入错误使用红色。浅色徽标分别用 `success-text`、`warning-text`、`destructive-text` 加深文字，底色与边框仍取状态色。内存和磁盘空间占用超过 90% 时，对应进度条转为琥珀色。

## Typography

[根布局](web/src/app/layout.tsx)为标题和正文加载 Geist，后备为系统无衬线字体。读数、刻度和地址用 Geist Mono，后备为系统等宽字体。中文由系统补齐。以下按 16px 根字号换算。

| 用途 | 字号 / 行高 | 字重与字距 |
| --- | --- | --- |
| 设备标题 | 24/32px，640px 起 30/36px | 600，−0.025em |
| 指标读数 | 20px，640px 起 24px，1280px 起 30px，行高 1 | 600，−0.025em，等宽数字 |
| 区块标题 | 16/24px | 600，−0.025em |
| 正文与常规按钮 | 14/20px | 正文 400，按钮 500 |
| 表头、统计标签 | 12/16px，部分统计标签 11px | 500，+0.05em，拉丁字母大写 |
| 分段读数与刻度 | 读数 12/16px，坐标刻度 11px | 读数 500，刻度 400 |

**The Baseline Rule.** 数值与单位基线对齐，间隔 4px。单位用常规字重，640px 起从 12px 增至 14px。无读数显示「–」并省略单位。

## Layout

[仪表盘](web/src/components/Dashboard.tsx)的导航、主体、页脚共用居中容器，最宽 80rem。间距以 4px 为一档，组内常用 4–10px。

| 视口宽度 | 布局变化 |
| --- | --- |
| 小于 640px | 左右各 16px，区块间隔 24px。单行导航优先展示设备选择。在线率独占一行，下载、上传并排。 |
| 640px 起 | 左右各 24px，区块间隔 32px。标题与时段并排，在线率、下载、上传三列等宽。 |
| 768px 起 | 常规鼠标控件恢复紧凑高度。粗指针设备保留触控尺寸。 |
| 1024px 起 | CPU 与内存图并排，磁盘摘要占 280px。重拨记录从逐条摘要切换为表格。 |
| 1280px 起 | 放大主读数。设备较少且名称较短时展开为标签导航。 |

## Elevation & Depth

**The Elevation Rule.** 常驻卡片用细边和浅阴影，浮层加深阴影。吸顶导航用 85% 页面底色、12px 背景模糊和一条底边。

| 阴影 | box-shadow | 用途 |
| --- | --- | --- |
| xs | `0 1px 2px 0 rgb(0 0 0 / 5%)` | 指标卡、普通卡片、输入框、实体与描边按钮 |
| sm | `0 1px 3px 0 rgb(0 0 0 / 10%), 0 1px 2px -1px rgb(0 0 0 / 10%)` | 登录卡片 |
| md | `0 4px 6px -1px rgb(0 0 0 / 10%), 0 2px 4px -2px rgb(0 0 0 / 10%)` | 下拉菜单、图表提示 |
| lg | `0 10px 15px -3px rgb(0 0 0 / 10%), 0 4px 6px -4px rgb(0 0 0 / 10%)` | 基础对话框。全屏速率图去掉阴影、边框和圆角。 |

## Shapes

边框宽 1px。卡片圆角 12px，警告框 8px，控件和浮层 6px，菜单项 4px，均值标签 2px。分段控件仅两端圆角，相邻项共用边线。

## Components

### 导航与筛选

[导航](web/src/components/TopNav.tsx)在宽屏上用卡片底色和细边标出当前设备。窄于 1280px、含汇总超过四项或设备名过长时用下拉框。导航与登录页共用 28px 浅绿底上的 16px 脉冲图标。[浏览器图标](web/src/app/icon.svg)保留独立配色。

[时段](web/src/components/DeviceHeader.tsx)与单位控件常规高度 32px，左右内边距分别为 10px 和 8px。选中项持续显示内边线和底色，悬停只加强文字和底色。窄于 768px 或使用粗指针时，按钮、分段选项和选择器至少 44px 高。

### 按钮与登录

[按钮](web/src/components/ui/button.tsx)默认高 36px，左右各 16px，带图标时收至 12px。主按钮悬停底色降至 90%。退出、重试和全屏用描边，主题和展开用透明底，悬停显底。组件库另有次要、危险和链接变体。

[登录卡](web/src/components/LoginForm.tsx)居中，最宽 384px。密码框高 36px，提交按钮与其等宽。输入字号在 768px 起从 16px 收至 14px。聚焦显示 3px 半透明环，错误用红边和关联提示，提交时禁用并降至 50% 不透明度。

### 卡片、表格与状态

[指标区](web/src/components/StatFigures.tsx)把时段在线率、下载、上传放在同一张卡片中。缺报与未连接入口置于读数上方，CPU、内存和指标说明放在底部。窄屏读数区内边距为纵向 20px、横向 16px，640px 起四边各 24px。[线路表](web/src/components/LinesSection.tsx)固定首列，窄屏在状态旁同步显示上传和在线率。

徽标用 12px 文字和 2px × 8px 内边距。连接状态用彩边浅底，缺失与过期用中性底，未知用描边。[重拨事件](web/src/components/EventsSection.tsx)分开表示触发原因与执行结果。窄屏优先同时显示时间、设备、线路和结果，MAC 与详细原因可展开。

### 图表与联动

[时间图](web/src/components/TimeChart.tsx)的速率绘图区高 320px，CPU、内存和单线速率图高 180px。曲线固定笔宽，端点和转角取圆形。上传线最后绘制，下填 12% 翡翠绿。均值用虚线，缺口断开并绘制 135° 斜纹。重拨用菱形，失败转红，密集时收为短竖线。

指针、触摸和左右键均能读取区间值。图表容器宽度达到 34rem 时，提示框最宽 208px，均值标签为 11px。更窄时把读数和均值移到图下，低于 26rem 隐藏偶数位横轴刻度。激活重拨标记可查看同期事件。[时间线](web/src/components/LineTimeline.tsx)支持上下键换行。保留键盘播报和 2px 焦点环，环外移 4px。

### 刷新与动效

切换设备或时段时，只展示匹配当前选择的数据。加载、请求失败和成功但无有效采样各有说明。同一视图刷新失败时标出最近成功时间，并提供重试。曲线向右展开（700ms），主题交叉淡化（220ms）。减少动态效果时取消等待与主题过渡，常规动画缩至 1ms。

## Do's and Don'ts

### Do:

- **Do** 统一速率曲线、流量柱与图例的上传色和下载色。
- **Do** 为时间图、流量图和线路时间线留出 72px 标签列，保持绘图区左缘对齐。
- **Do** 两种主题都用文字说明状态，用斜纹标明缺口。

### Don't:

- **Don't** 把缺少采样画成零速率，或用实线连接缺口两端。
- **Don't** 把重拨记录里的「已上传」标成「已恢复」。
- **Don't** 让发光、装饰渐变或营销大标题抢占读数空间。
