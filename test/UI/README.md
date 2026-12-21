# Opus Magnum Solution Hex Visualizer (`omsim/test/UI`)

纯前端 JavaScript + Node 静态服务器的可视化工具，位于 `omsim/test/UI`，仅支持官方 **`.puzzle` / `.solution`（v7）** 格式，不再支持此前的配方规划 JSON 格式。

## 功能

- **官方 `.solution` 解析与渲染**
  - 解析 `.solution` 部件坐标/旋转/尺寸、glyph 占格、`input`/`out-std` 分子、`track` 轨道格、机械臂与 `baron`/`ravari` 轮盘
  - 按 `solution.puzzle` 自动匹配 `omsim/test/puzzle` 下同名 `.puzzle` 文件，读取输入/输出分子原子坐标与键
  - 解码机械臂指令带（`R/r` 旋转、`P/p` pivot、`G/g` 抓取/放下、`E/e` 活塞、`A/a` 轨道移动、`O` 空操作、`B` halt、`C` repeat、`X` reset）
  - 按周期回放：时间轴 `0 … cycles`，支持 Play/Pause、Prev/Next、Reset、速度 1–6 cycles/s、键盘 `Space / ←→ / Home / End`
- **Solution library（层次化文件夹浏览）**
  - 自动列出 `omsim/test/solution` 下的**非 production** 解（排除含 `out-rep`/`pipe` 或 puzzle 带 production info 的解）
  - 按实际目录结构显示文件夹（带递归文件数量）：点击文件夹进入，顶部面包屑 + `↑ Up` 返回上级
  - 每个目录内显示子文件夹和 `.solution` 文件（附 puzzle/cycles/cost/area/instructions 摘要）；单击选中、双击或按 **Load selected solution** 加载
  - 搜索框支持跨目录搜索路径/puzzle/名称，结果按所属文件夹分组显示；点击分组标题可跳转到对应文件夹
  - 服务端接口：
    - `GET /api/solutions` — 非 production 解列表
    - `GET /api/solution?path=<相对 test/solution 的路径>` — 指定解 + 自动匹配 puzzle
    - `GET /payload.json` — 启动时通过 `--solution/--input` 指定的当前解（未指定则 404）
- **棋盘渲染**
  - 轴向六边形网格 `(u,v)`，悬停显示坐标及该格 glyph / 原子 / 轨道 / 机械臂信息，`Coords` 可显示全部坐标
  - 原子圆形 + 元素符号/名称，键连线，glyph 六边形占格 + 文字标签，输入输出虚线区域 + 分子预览，轨道格/折线，机械臂底座/连杆/夹爪/多抓取臂/活塞长度/轮盘原子，历史轨迹
  - 右侧面板：当前周期执行的动作、部件列表、solution 指标（cycles/cost/area/instructions）
- **文件加载**
  - 头部 **Load .solution** 加载本地 `.solution`；若当前 puzzle 不匹配会提示点击 **Load .puzzle** 选择对应 `.puzzle`
  - `index.html` 可直接用浏览器打开（file://）加载本地文件

## 启动

`server.mjs` 会自动向上定位 omsim 根目录（`omsim/test/UI` 的 `../..`），puzzle 目录为 `omsim/test/puzzle`，solution 库为 `omsim/test/solution`。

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
├── server.mjs      # 本地服务器（.puzzle 匹配、/api/solutions、/api/solution、独立 HTML 导出）
├── package.json
└── README.md
```

## 说明

- 仅可视化机器布局与机械臂/指令运动学；不在浏览器中执行完整的原子化学/碰撞模拟（输入输出分子以静态预览显示）。
- 生产谜题（`out-rep` / `pipe` / cabinet）不支持。
- 来源：项目 `project/Opus_Magnum_sim/app_ui` 的 JavaScript 版本副本，专用于官方 `.puzzle`/`.solution` 格式。
