# FakeCurve

[简体中文](README.md) | [English](README.en.md)

**零后端纯网页学术论文 PDF 矢量曲线取证工具：一键检测伪随机数（PRNG）合成曲线与跨图复制/平移，并自动生成最小复现 Python 画图代码。**

- **在线使用（GitHub Pages）**：https://justvelkhana.github.io/FakeCurve/
- **隐私安全**：100% 在浏览器本地运行（`PDF.js` + Web Workers），论文 PDF **不会上传到任何服务器**。

---

## 免责声明

> **重要提示**：**FakeCurve** 是一个自动化统计与矢量几何辅助筛查工具，仅用于科研可复现性核查与技术研究。
>
> - **命中结果不构成对学术不端的主观定性或指控。** 曲线与标准随机种子流或同文其他曲线高度一致，可能源于作者声明的合成模拟实验、示意草图或占位图等合法原因。
> - **未命中同样不证明数据绝对真实。** v1 首版仅分析 PDF 矢量曲线路径，不覆盖 PNG/JPEG 位图曲线、对数坐标轴、未收录的随机种子或复杂非线性变换。
> - 请务必结合论文正文、实验说明与原始实验日志独立核实后再作判断。

---

## 核心功能

- **极简一键本地扫描**：拖拽或选择 PDF 点击「开始扫描」，浏览器多线程 Web Worker 并发计算，支持实时进度条与随时取消。
- **高鲁棒矢量提取**：完整解析 `PDF.js` 绘图指令栈，兼容 Matplotlib / LaTeX / Illustrator 以及 PowerPoint 导出的嵌套 Form XObject、CTM 变换栈与共线简化（`path.simplify`）缺口重建。
- **位精确 Python / NumPy 伪随机数引擎**（与真实 Python `numpy` + `random` 输出自动化校验误差 `< 1e-14`）：
  - NumPy 旧版 `MT19937`：`np.random.seed(s)` → `randn()` / `rand()`
  - NumPy 新版 `PCG64`：`np.random.default_rng(s)` → `standard_normal()` / `random()`
  - Python 标准库 `random.Random(s)`：`gauss(0, 1)` / `random()`
- **多类型噪声与趋势自动拟合**：
  - 快速模式扫描分块偏移（`0, N, 2N, ...`），命中种子自动向全文其余曲线广播扩扫至 32 块；深度模式可选开启 **任意偏移 FFT 扫描**。
  - 同时支持加性白噪声、滑动平均（`MA3/5/7/9`）、指数平滑（`EMA`）与累积随机游走（`cumsum`）。
  - 命中后自动按 BIC 准则反推确定性趋势（`linear`、`exp`、`exp + damped sin`、`logistic` 或平滑兜底）。
- **严格防误判统计验证**：
  - 零信息泄露去趋势（对照检验严格不使用命中种子）。
  - 精确 **Bonferroni 多重检验校正**（$p_{\text{adj}}$），对 `MA`/`EMA`/`cumsum` 在精确白化创新空间执行校验。
  - `1,000`（快速）/ `5,000`（深度）对照种子零分布检验 + `seed + 1` MSE 退化倍率检验。
  - 强制有效顶点数 `N_verts >= 25` 下限，杜绝短曲线偶发假阳性。
- **跨图 / 跨子图复制检测**：自动识别跨页或跨子图的完全一致复制、恒定纵轴平移及仿射缩放。
- **可视化证据与最小复现代码**：直接输出三联 SVG 验证图（曲线叠加 · 噪声散点 `命中种子` vs `seed+1` · 对照直方图）、Markdown 诊断报告，以及一键复制/下载的最小 `numpy` + `matplotlib` 复现脚本。

---

## 原理说明与致谢

检测流程参考 [ETH Zürich SRI Lab — Irregularities in ICLR 2027](https://www.sri.inf.ethz.ch/blog/iclr2027-irregularities) 提出的曲线取证方法：

1. 从 PDF 矢量路径中提取单调数据曲线与对应子图坐标框；
2. 重建等步长采样序列，分离平滑趋势与高频随机残差；
3. 并发比对各伪随机数生成器、种子、偏移与滤波后的残差相关性；
4. 联合反推解析公式（`y = f(t) + sigma * z`），并通过对照种子与 Bonferroni 校正确认统计显著性。

---

## v1 已知局限

- **仅支持矢量图**：嵌入的 PNG/JPEG 位图曲线在 v1 不做像素追踪，页面存在位图时会自动弹出提示。
- **默认线性坐标轴**：v1 暂不自动反演对数坐标轴（log-scale）。
- **种子搜索范围**：快速模式覆盖 `0..2000` 及常见种子（`1990..2035`、`3407`、`4242`、`12345`、`123456`、`1337`、`9999` 等）；深度模式可扩展至 `0..10000`。

---

## 本地开发与测试

```bash
npm install
npm run dev      # 启动本地开发服务器
npm test         # 运行全部 Vitest 单元测试与端到端测试
npm run build    # TypeScript 类型检查并打包静态产物到 dist/
```

---

## 开源协议

[MIT](LICENSE)
