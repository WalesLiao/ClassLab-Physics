# ClassLab·Physics 物理实验室

[![Version](https://img.shields.io/badge/version-1.3.5-blue.svg)](#)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0.html)
[![Offline](https://img.shields.io/badge/runtime-offline-2ea44f.svg)](#)

面向高中物理课堂的本地虚拟实验演示工具。**纯 Canvas 2D、零前端依赖、单版本、默认完全离线**；内置电路、运动学与动力学、单摆、动量守恒、几何光学与波动光学共 **11 个实验**。

- 开发者：**WalesLiao**
- 版本：**1.3.5**
- 仓库：<https://github.com/WalesLiao/ClassLab-Physics>
- 开源许可证：**GNU General Public License v3.0（GPL-3.0）** — <https://www.gnu.org/licenses/gpl-3.0.html>

## 功能亮点

- **11 个内置实验**：两灯串联、两灯并联、电源电动势与内阻、路端电压、电容充放电、平抛运动、牛顿第二定律、单摆、动量守恒、玻璃砖折射、双缝干涉。
- **18 个可放置元件**：电路 9 种、力学 7 种、光学 2 种；实验专用装置只在预设中出现。
- **完整教学交互**：元件连线、旋转、图层、属性调节、实时读数、数据记录与 CSV 导出、PNG 截图、图表。
- **实验文件 `.clab`**：本地另存、加密混淆、拖放打开；支持把文件拖到 exe 快捷方式打开。
- **首选项**：系统默认（重力、空气阻力、比例尺、启动时首页）、每个元件默认性质、23 项可自定义快捷键。
- **教程与关于**：内置 39 页图文教程；关于页采用目录式，含软件信息、完整用户协议、GPL 开源许可与致谢、项目仓库、检查更新。
- **光学反射光与线型**：激光光源可同时显示折射光与反射光；反射光默认打开，最大反射次数可单独设置（默认 3 次），多光源各自按波长着色；折射/反射光线型可各自设为实线、虚线、点线、点划线。
- **滑轨弹性与端点连接**：每次碰撞有效恢复系数取两物体弹性的乘积；无摩擦/无阻力且有效弹性 1 时离散吸附也做机械能校正。首次非弹性接触会写入接触记忆，过 V 形接缝不再速度减半。滑轨/传送带端点有可见结点，相邻结点可平滑转入下一条表面；地面结点同样可衔接，经结点改变高度时按机械能守恒换算速度（不再保持速率硬搬位置），并把结点识别距离按步长收紧以消除瞬移。
- **倾斜传送带与自身受力图**：传送带倾角可调（默认 0°），有动摩擦因数 μ（0.01~2，不可为 0）；滑轨或传送带自己的「显示受力示意图」研究对象是它本身，会在几何中心画小球对它的反作用力 N′/f′，不再复制小球的受力。
- **圆形滑轨弧段与双侧运动**：小球可在圆环内侧/外侧运动，不再从凸面瞬移到凹面；负角/跨 0°/半圆等弧段与碰撞范围统一，空白区不再有轨道模型；元件选择界面缩略图改为四分之一圆弧，教程预览/命中框按实际弧段显示。
- **轨迹与光路线宽**：力学小球轨迹、单摆轨迹、下落轨道/传送带轨迹、光学主光路和反射光都使用世界坐标线宽；轨道可设轨迹颜色。光学光源仍可缩放；力学六类不再乘旧 scale。
- **精确尺寸与碰撞箱（1.3.5）**：球用半径，滑轨/斜面用长度+厚度，圆形滑轨用半径+厚度，传送带用长度+高度，绳/杆用长度(m)；六类力学元件不再显示通用“缩放”。统一 `mechanicalCollisionBox()` 从这些精确数值算世界坐标碰撞箱并用于命中/选择框（绳/杆按连接线段胶囊，含实时目标端点）；旧存档的 scale 会在载入时自动折算进尺寸并置1。属性长度用 m、速度用 m/s（X/Y 坐标仍 px）。
- **地面范围与实时唤醒（1.3.5）**：地面仅在自身长度×scale 的横向范围内支撑；球/轨道滑出边界后自由下落。运行中移动地面会清空落地缓存，轨道下一帧就用新地面重判，无需先复位；按复位会把被推走/滑出画布的轨道恢复初始位姿。未锚定圆轨在持续贴圈时也向轨道传法向反冲，球+圆轨总动量守恒。
- **动摩擦（1.3.5）**：弹性1、球浅浮在轨面约1px时不会再因微弹跳漏掉摩擦；小于50px/s的微碰撞按贴轨处理并持续受 μg 摩擦，摩擦反冲会传给未锚定轨道。
- **颜色自定义**：小球颜色与轨迹颜色可点预设色块，也可输入 `#RRGGBB` / `#RGB`（可省略 #）；轨迹预设移除了与默认色重复的黄色。
- **滑动变阻器滑块**：属性面板新增“接入电阻”滑块（Ω），与 `ratio` 双向同步，电路实时重算。
- **轨道落地与地面参数**：未锚定的滑轨/传送带/圆形滑轨像普通物体一样始终受重力下落（没有地面也下落）；有地面时从上方穿入则被挡住（按双方弹性乘积反弹/停下），本来就在地面下方的仍继续下落；锚定轨道不动。编辑吸附对齐**实体底边**到地面：水平轨中心 y=地面−厚度/2，完整圆轨道中心 y=地面−半径−厚度/2。地面摩擦按法向冲量计算，摩擦为 0 时小球可在地面持续滑动。
- **统一参与碰撞**：所有球、轨道、地面始终参与碰撞，已删除全部“参与碰撞”开关。滑轨/传送带/圆形滑轨按实际厚度（传送带高度）做实体碰撞：上下表面、内/外圈、两侧端面都能撞；**未锚定**轨道与圆形滑轨具有质量，被球撞击时按有限质量两体冲量获得反冲速度（锚定轨道无限质量保持静止）。下落轨道也会与下方小球发生竖直动量交换。
- **1.3.5 稳定性修复**：修正 `resolveSupportBallImpacts` 中斜面切向为 undefined 导致 `along=NaN` 的错误——它曾让**任何球都撞到所有下落轨道**，造成第二轨被远端小球莫名弹起；修正后按真实横向范围检测。新增子步末地面兜底，圆形/斜面约束不会把球压进地下后继续下落。
- **方向与轨迹**：小球初速度与抛射角支持 0–360°，可直接设 180° 反向发射；轨道/传送带轨迹默认黄色并支持轨迹颜色，默认黄色预设不再显示灰蓝。
- **检查更新**：用户主动从 GitHub 读取公开版本信息，发现新版本只提示并打开下载页，不自动下载、不自动覆盖。
- **绿色 exe 文件夹**：发布包内含 `ClassLab-Physics.exe`（原生 WinForms + WebView2 窗口宿主）与完整离线资源，任务栏名称/图标由本软件窗口提供；无需安装 Node/Python，不写注册表。
- **安装器**：Inno Setup 安装版默认装到 `C:\Program Files\ClassLab-Physics`（UAC 管理员确认），创建开始菜单/可选桌面快捷方式并注册 `.clab` 文件关联。

## 快速开始

### 下载

- **Release 下载**：<https://github.com/WalesLiao/ClassLab-Physics/releases>
- 安装版：`ClassLab-Physics-Release-1.3.5-setup.exe`（默认安装到 `C:\Program Files\ClassLab-Physics`）
- 便携版：`ClassLab-Physics-1.3.5-win-x64.zip`（解压后直接运行 exe，不写注册表）

### 使用发布包

1. 下载/解压 `ClassLab-Physics-1.3.5-win-x64.zip`。
2. 双击 `ClassLab-Physics-1.3.5\ClassLab-Physics.exe`。
3. 在顶部「实验」菜单选择内置实验，点「继续」开始演示；右侧可改属性并查看读数。

系统要求：Windows 10/11 x64，已安装 Microsoft Edge WebView2 Runtime（Windows 10/11 通常随 Edge 自带）。

### 从源码运行

```powershell
# 方式一：双击 start.bat；或直接运行：
.\start.bat

# 方式二（开发/浏览器）：
# 也可用 Edge 以 --allow-file-access-from-files 打开 index.html，或任意现代浏览器直接打开 index.html。
```

### 从源码构建 exe 文件夹

```powershell
powershell -ExecutionPolicy Bypass -File tools\build_release.ps1
```

输出到 `dist/ClassLab-Physics-1.3.5/` 与 `dist/ClassLab-Physics-1.3.5-win-x64.zip`。发布包只含运行文件、exe、LICENSE、NOTICE、version.json，**不包含 README 或 Markdown 用户协议**。

## 文档

- [使用文档](docs/使用文档.md)：快速上手、界面、功能教程、11 个实验步骤、18 个元件、首选项、快捷键、文件与常见问题。
- [技术文档](docs/技术文档.md)：架构、模块、`.clab` 格式、物理求解、编辑器、首选项、更新、安全、测试与构建。

软件内「设置 → 教程」有与本文档对应的 39 页教程（10 个功能、11 个实验、18 个元件）；「设置 → 关于 ClassLab·Physics」包含完整软件信息、用户协议、开源许可与致谢、项目仓库及检查更新。

## 测试

```powershell
# 静态与历史目录检查
python tools/check_sources.py
python tools/check_target.py
python tools/check_experiments.py --md

# 单元测试
node test/run_tests.mjs
node test/kinematics_tests.mjs
node test/pendulum_tests.mjs
node test/wire_tests.mjs
node test/v121_tests.mjs
node test/v130_tests.mjs

# 浏览器验收（headless Edge）
node test/acceptance.mjs
node test/acceptance_ui.mjs
node test/acceptance_m1.mjs
node test/acceptance_m2.mjs
node test/acceptance_pendulum.mjs
node test/acceptance_rc.mjs
node test/acceptance_e14.mjs
node test/acceptance_l8.mjs
node test/acceptance_l6.mjs
node test/acceptance_l2.mjs
node test/acceptance_release.mjs
node test/acceptance_optics_force.mjs
node test/acceptance_110.mjs
node test/acceptance_121.mjs
node test/acceptance_130.mjs
```

> 浏览器测试通过 CDP 启动独立配置的 headless Edge；请勿在桌面正在编辑时使用会结束所有 Edge 进程的旧式便利脚本。详见测试脚本头部。

## 数据与隐私

- 软件默认离线运行，不登录、不上传实验数据；实验文件保存在本地。
- 仅当用户主动点击「关于 → 检查更新 → 检查更新」时，才通过 HTTPS 读取 GitHub 上本项目公开的版本信息（只读、无 token、无查询数据上传）。
- 除该操作外没有外部网络请求；CSP 限制外部连接。
- `.clab` 是自定义头 + ZIP 混淆格式，用于避免被文本编辑器误读，**不是强加密**，请勿用于敏感数据。
- 原生窗口的 WebView2 数据默认保存在 exe 同目录 `webview-data`（回退 `%LOCALAPPDATA%\ClassLab-Physics\WebView2`），不影响日常浏览器。

## 开源许可与致谢

本项目以 **GPL-3.0** 开源。许可证全文见 <https://www.gnu.org/licenses/gpl-3.0.html>；软件目录的 `LICENSE` 为标准英文全文，`NOTICE` 为致谢与第三方许可说明。

致谢（许可证名与仓库链接）：

- **Chromium** — BSD-3-Clause — <https://github.com/chromium/chromium>
- **Microsoft Edge WebView2 Runtime** — Microsoft 专有许可（非开源组件，底层 Chromium 按 BSD-3-Clause） — <https://learn.microsoft.com/microsoft-edge/webview2/>
- **Microsoft.Web.WebView2 SDK（Core / WinForms / WebView2Loader DLL）** — BSD-3-Clause（WebView2 SDK LICENSE） — <https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4402.50>（随包 `licenses/LICENSE-WebView2.txt` 与 `licenses/NOTICE-WebView2.txt`）
- **Antlr3.Runtime 3.5.2-rc1** — BSD-3-Clause — <https://github.com/antlr/antlr3>（WebView2 SDK NOTICE 列出的第三方组件）
- **StringTemplate4 4.0.9-rc1** — BSD-3-Clause — <https://github.com/antlr/stringtemplate4>（WebView2 SDK NOTICE 列出的第三方组件）
- **.NET Framework 4.x / C# 编译器（csc.exe）/ Windows Forms / System.Drawing** — Microsoft .NET Framework 许可（参考源 MIT） — <https://github.com/microsoft/referencesource>（exe 窗口宿主编译与消息弹窗）
- **Windows PowerShell** — MIT — <https://github.com/PowerShell/PowerShell>（构建脚本 zip 与 start.bat 路径编码）
- **Node.js** — MIT — <https://github.com/nodejs/node>（仅开发期测试）
- **Python** — PSF-2.0 — <https://github.com/python/cpython>（仅开发期脚本）
- **Pillow** — HPND — <https://github.com/python-pillow/Pillow>（仅开发期图像处理）

另参考 WHATWG HTML Standard、W3C DOM/Canvas 2D 标准与 MDN Web Docs。完整说明见 `NOTICE`。

## 许可证官方链接

- GNU GPL v3.0：<https://www.gnu.org/licenses/gpl-3.0.html>
- GPL 纯文本：<https://www.gnu.org/licenses/gpl-3.0.txt>
