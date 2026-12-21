# Opus Magnum Solution Hex Visualizer (`omsim/test/UI`)

纯前端 JavaScript + Node 静态服务器的可视化工具，位于 `omsim/test/UI`，仅支持官方 **`.puzzle` / `.solution`（v7）** 格式，不再支持此前的配方规划 JSON 格式。

## 功能

- **官方 `.solution` 解析与渲染**
  - 解析 `.solution` 部件坐标/旋转/尺寸、glyph 占格、`input`/`out-std` 分子、`track` 轨道格、机械臂与 `baron`/`ravari` 轮盘
  - 按 `solution.puzzle` 自动匹配 `omsim/test/puzzle` 下同名 `.puzzle` 文件，读取输入/输出分子原子坐标与键
  - 解码机械臂指令带（`R/r` 旋转、`P/p` pivot、`G/g` 抓取/放下、`E/e` 活塞、`A/a` 轨道移动、`O` 空操作、`B` halt、`C` repeat、`X` reset）
  - 按周期回放：时间轴 `0 … cycles`，支持 Play/Pause、Prev/Next、Reset、速度 1–6 cycles/s、键盘 `Space / ←→ / Home / End`
  - 加载 trace 后，**Next atom move** 会跳到下一次原子位移并播放相邻的抓取、移动和放下动作，随后暂停。勾选 **Skip empty travel** 后按 Play，可跳过所有夹爪都空着且棋盘没有变化的周期。默认逐周期播放，Prev/Next 始终只走一个周期。
  - **Airship Fuel** 的 1403 周期解中，首次移动在第 2 周期，下一次在第 34 周期。中间的 `empty grab` 表示夹爪闭合但未抓到原子。交付计数在第 203、443、683、923、1163 和 1403 周期依次增加。
- **导出 MP4**
  - 在棋盘右上方点击 **Export MP4**，按当前速度导出完整解，从第 0 周期开始，结尾停留半秒。输出为 1920×1080、60 fps、H.264 无声视频。
  - 画面自动适配机械臂和原子的活动范围，保留元素符号、轨道、运动轨迹和 glyph 图标。视频不包含控件、侧栏、坐标或文字标签。当前缩放、进度和 **Skip empty travel** 不影响导出。
  - 导出期间可继续使用页面，点击 **Cancel** 可取消。请保持页面打开。完成后浏览器自动下载，也可以在 15 分钟内点击 **Download MP4** 再次下载。
  - 需通过本地 Node 服务器启动，编译 `omsim-trace`，并在 PATH 中安装带 `librsvg` 解码器和 `libx264` 编码器的 FFmpeg。独立 HTML 和 `file://` 模式不支持导出。
- **Solution library（层次化文件夹浏览）**
  - 自动列出 `omsim/test/solution` 下的**非 production** 解（排除含 `out-rep`/`pipe` 或 puzzle 带 production info 的解）
  - 按实际目录结构显示文件夹（带递归文件数量）：点击文件夹进入，顶部面包屑 + `↑ Up` 返回上级
  - 每个目录内显示子文件夹和 `.solution` 文件（附 puzzle/cycles/cost/area/instructions 摘要）；单击选中、双击或按 **Load selected solution** 加载
  - 搜索框支持跨目录搜索路径/puzzle/名称，结果按所属文件夹分组显示；点击分组标题可跳转到对应文件夹
  - 服务端接口：
    - `GET /api/solutions` — 非 production 解列表
    - `GET /api/solution?path=<相对 test/solution 的路径>` — 指定解 + 自动匹配 puzzle
    - `GET /payload.json` — 启动时通过 `--solution/--input` 指定的当前解（未指定则 404）
    - `GET /api/trace?path=...&start_cycle=0&max_frames=1200` — 返回起始快照及之后最多 1200 个连续周期。省略 `start_cycle` 时仍按原方式对完整解采样。
    - `POST /api/trace` — 本地上传 `.solution`/`.puzzle` 时由服务器写临时文件后生成 trace
- **Arm schedule Gantt chart**
  - 主棋盘下方新增 **Arm schedule (Gantt)**：每个机械臂一行，按周期绘制动作色块（Rotate / Grab / Release / Pivot / Piston / Track）
  - 金色播放头随回放移动；鼠标悬停显示 `arm · cycle · action`；点击或拖动 Gantt 可直接跳转/拖动周期
  - 大周期数（>5000）自动按像素采样绘制，避免生成过多图形元素
- **布局优化**
  - Solution parts 与 Solution metrics 移到主工作区下方的全宽 dashboard（Gantt + 两栏面板），不再放在右侧窄栏导致左侧大片空白
  - Solution parts 改为自适应多列紧凑网格并限制高度滚动；Solution metrics 部件列表压缩为多列滚动网格；Current cycle 面板限高滚动
- **Live object trace（原子生成/搬运/转化/交付动画）**
  - `omsim-trace`（根目录 `trace.c`）输出原子快照、交付事件和模拟器的运动记录。第 N 帧的 `moves` 描述第 N−1 帧到第 N 帧的运动，含旋转中心与方向或平移量，以及运动完成、末次 glyph 处理前的原子和键。
  - 每帧的 `grips` 按机械臂记录各夹爪实际抓持状态，`delivered` 是截至当前周期的累计交付数。分段加载时，`followingMove` 指向下一段中首次发生原子位移的周期。
  - 抓取时夹爪闭合，原子留在原位。旋转时整组原子绕底座运动，pivot 时绕夹爪运动，活塞和轨道移动时整组原子平移。夹爪与原子共用同一周期进度，暂停可查看中间姿态。输入补充和键变化使用短暂的淡入淡出效果。
  - 长解按需加载连续的 1200 周期，播放时预取下一段。缺失中间帧时保留上个快照，避免在指令执行前展示未来的运动。
  - 输出达成时输出区域出现金色虚线高亮与 `DELIVERED` 提示
  - trace 模式下隐藏静态输入预览，淡化静态输出预览，避免与真实原子混淆
  - Solution details 面板显示 `Object trace: loaded (N frames)`（若未编译 `omsim-trace` 则显示 unavailable，布局/机械臂回放仍可用）
- **棋盘渲染**
  - 轴向六边形网格 `(u,v)`，悬停显示坐标及该格 glyph / 原子 / 轨道 / 机械臂信息，`Coords` 可显示全部坐标
  - 原子圆形 + 元素符号/名称，键连线，glyph 六边形占格 + 文字标签，输入输出虚线区域 + 分子预览，轨道格/折线，机械臂底座/连杆/夹爪/多抓取臂/活塞长度/轮盘原子，历史轨迹
  - 右侧面板：当前周期执行的动作、部件列表、solution 指标（cycles/cost/area/instructions）
- **文件加载**
  - 头部 **Load .solution** 加载本地 `.solution`；若当前 puzzle 不匹配会提示点击 **Load .puzzle** 选择对应 `.puzzle`
  - `index.html` 可直接用浏览器打开（file://）加载本地文件

## 启动

`server.mjs` 会自动向上定位 omsim 根目录（`omsim/test/UI` 的 `../..`），puzzle 目录为 `omsim/test/puzzle`，solution 库为 `omsim/test/solution`。

> 更新 `trace.c` 后需在 omsim 根目录重新运行 `make omsim-trace`，并重启 UI 服务器以加载新脚本。也可以在 `test/UI` 下运行 `npm test`，自动构建辅助程序并检查夹爪与原子的同步。
>
> ```bash
> cd ../..          # omsim 根目录
> make omsim-trace
> cd test/UI
> ```

```bash
cd omsim/test/UI

# 启动后使用侧栏 Solution library 选择解
npm run dev
# 或
node server.mjs --no-browser --port 8000

# 直接指定一个 .solution（自动匹配 puzzle）
node server.mjs --no-browser --port 8000 \
  --solution ../solution/jinyou-archive/102_Face\ Powder_R_I5_50G_184C_15A_5I_5P.solution

# 显式指定 .puzzle（可选）
node server.mjs --solution /path/file.solution --puzzle ../puzzle/campaign/ch1-and-prologue/P009.puzzle

# 导出独立 HTML（内联 JS/CSS/solution/puzzle 数据）
node server.mjs --solution ../solution/jinyou-archive/102_Face\ Powder_R_I5_50G_184C_15A_5I_5P.solution \
  --export-html ../solution_view.html
```

仅接受 `.solution` 文件；传入 `.json` 会报错 `JSON solver/plan results are not supported in omsim/test/UI`。Production 解会被过滤/拒绝。

## 文件

```text
omsim/test/UI/
├── index.html      # 页面骨架
├── styles.css      # 深色主题样式
├── molecule.js     # 原子/键/glyph 元数据、六边形几何、.puzzle v3 解析
├── solution.js     # .solution v7 解析、真实布局场景构建、指令带解码 (C/X)、逐周期机械臂运动
├── renderer.js     # SVG 渲染（网格/轨道/IO/glyph/机械臂/轮盘/历史轨迹）
├── app.js          # 回放控制、solution 面板、缩放平移、坐标悬停、文件加载、solution library
├── video.mjs       # 使用同一 SVG 渲染器和 FFmpeg 导出棋盘动画
├── playback.test.mjs # 基于仓库内真实解的回放和视频导出回归测试
├── server.mjs      # 本地服务器（.puzzle 匹配、/api/solutions、/api/solution、独立 HTML 导出）
├── package.json
└── README.md
```

## 说明

- 化学反应与碰撞由服务端的 omsim 计算。直接通过 `file://` 打开或没有 trace 辅助程序时，仍可查看机械臂回放与静态输入输出预览。
- 生产谜题（`out-rep` / `pipe` / cabinet）不支持。
- 来源：项目 `project/Opus_Magnum_sim/app_ui` 的 JavaScript 版本副本，专用于官方 `.puzzle`/`.solution` 格式。
