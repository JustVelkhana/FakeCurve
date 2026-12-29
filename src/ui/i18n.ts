export type Lang = 'zh' | 'en';

export interface UiStrings {
  subtitle: string;
  dropTitle: string;
  dropHint: string;
  fileInputLabel: string;
  changeFile: string;
  scanBtn: string;
  scanningBtn: string;
  cancelBtn: string;
  advancedOptions: string;
  pagesLabel: string;
  pagesPlaceholder: string;
  modeLabel: string;
  modeFast: string;
  modeDeep: string;
  fftLabel: string;
  blindLogLabel: string;
  generatorsLabel: string;
  stageExtracting: string;
  stageScanning: string;
  stageVerifying: string;
  stageCrossChecking: string;
  stageDone: string;
  verdictConfirmed: string;
  verdictSuspicious: string;
  verdictNoHit: string;
  summaryPages: string;
  summaryCurves: string;
  summaryConfirmed: string;
  summarySuspicious: string;
  summaryReuse: string;
  summaryTime: string;
  copyPy: string;
  copied: string;
  downloadPy: string;
  downloadMd: string;
  rasterWarningTitle: string;
  rasterWarningBody: (pages: number[]) => string;
  mixedRasterWarningBody: (pages: number[]) => string;
  sectionFlagged: string;
  sectionConfirmed: string;
  sectionSuspicious: string;
  sectionReuse: string;
  sectionCode: string;
  sectionAllCurves: (count: number) => string;
  toggleBarLabel: string;
  toggleConfirmed: string;
  toggleSuspicious: string;
  toggleReuse: string;
  toggleCode: string;
  toggleAllCurves: string;
  showMore: (remaining: number) => string;
  showAll: string;
  badgeConfirmed: string;
  badgeSuspicious: string;
  badgeNoHit: string;
  chartOverlay: string;
  chartScatter: string;
  chartControlHist: string;
  legendExtracted: string;
  legendFitted: string;
  legendTrueSeed: string;
  legendNextSeed: string;
  relIdentical: string;
  relShift: string;
  relAffine: string;
  errorTitle: string;
  errorNoPdf: string;
  errorInvalidPages: string;
  errorNoGenerators: string;
}

export const STRINGS: Record<Lang, UiStrings> = {
  zh: {
    subtitle: '论文矢量曲线随机种子造假与跨图复制检测',
    dropTitle: '拖拽学术论文 PDF 到此处，或点击选择文件',
    dropHint: '支持矢量图表 PDF（Matplotlib / LaTeX / Illustrator / PPT 导出）',
    fileInputLabel: '选择 PDF 文件',
    changeFile: '更换文件',
    scanBtn: '开始扫描',
    scanningBtn: '扫描中…',
    cancelBtn: '取消',
    advancedOptions: '高级选项（页码范围 / 扫描深度 / 生成器）',
    pagesLabel: '页码范围（留空扫描全部）',
    pagesPlaceholder: '例如：21-22 或 1,3,5-8',
    modeLabel: '扫描模式',
    modeFast: '快速（种子 0–2000，推荐）',
    modeDeep: '深度（种子 0–10000，5000 对照）',
    fftLabel: '启用任意偏移 FFT 扫描（更慢，可抓非对齐流片段）',
    blindLogLabel: '盲扫无刻度对数纵轴（尝试 2/4/6 数量级反演；带文本刻度对数轴已自动反演）',
    generatorsLabel: '检测的伪随机数生成器',
    stageExtracting: '提取 PDF 矢量曲线与坐标轴…',
    stageScanning: '并发扫描 PRNG 随机种子…',
    stageVerifying: '公式拟合与控制种子统计验证…',
    stageCrossChecking: '跨图与跨子图复制/平移比对…',
    stageDone: '扫描完成',
    verdictConfirmed: '高置信检出随机种子合成曲线',
    verdictSuspicious: '检出可疑异常（种子流或跨图复制）',
    verdictNoHit: '未检出已知随机种子匹配或跨图复制',
    summaryPages: '扫描页数',
    summaryCurves: '矢量曲线',
    summaryConfirmed: '确认合成',
    summarySuspicious: '高度可疑',
    summaryReuse: '跨图复用',
    summaryTime: '耗时',
    copyPy: '复制 .py',
    copied: '已复制 ✓',
    downloadPy: '下载 .py',
    downloadMd: '导出 .md 报告',
    rasterWarningTitle: '位图页提示',
    rasterWarningBody: (pages) =>
      `第 ${pages.join(', ')} 页仅检测到 PNG/JPEG 位图而无矢量曲线。v1 版本仅分析矢量路径，未对位图曲线进行像素追踪。`,
    mixedRasterWarningBody: (pages) =>
      `第 ${pages.join(', ')} 页除矢量曲线外还包含嵌入 PNG/JPEG 位图，其中的位图曲线未在 v1 中进行像素追踪。`,
    sectionFlagged: '随机种子命中证据',
    sectionConfirmed: '确认合成曲线',
    sectionSuspicious: '高度可疑曲线',
    sectionReuse: '跨图 / 跨子图复制与平移',
    sectionCode: '最小复现画图代码（Python）',
    sectionAllCurves: (count) => `全部已提取矢量曲线明细（共 ${count} 条）`,
    toggleBarLabel: '按需展开结果模块',
    toggleConfirmed: '确认合成',
    toggleSuspicious: '高度可疑',
    toggleReuse: '跨图复用',
    toggleCode: '复现代码',
    toggleAllCurves: '全部曲线',
    showMore: (remaining) => `显示更多（剩余 ${remaining} 项）`,
    showAll: '显示全部',
    badgeConfirmed: '确认合成',
    badgeSuspicious: '高度可疑',
    badgeNoHit: '未命中',
    chartOverlay: '曲线拟合对比',
    chartScatter: '噪声散点（命中种子 vs seed+1）',
    chartControlHist: '对照种子相关分布',
    legendExtracted: '论文提取',
    legendFitted: '种子拟合',
    legendTrueSeed: '命中种子',
    legendNextSeed: 'seed+1 对照',
    relIdentical: '完全一致',
    relShift: '纵轴平移',
    relAffine: '仿射缩放',
    errorTitle: '扫描出错',
    errorNoPdf: '请先选择一个 PDF 文件。',
    errorInvalidPages: '页码范围格式有误，请使用如 21-22 或 1,3,5-8 的格式。',
    errorNoGenerators: '请至少勾选一个伪随机数生成器。',
  },
  en: {
    subtitle: 'Vector curve PRNG fabrication & cross-figure reuse detector',
    dropTitle: 'Drop an academic PDF here, or click to select',
    dropHint: 'Works on vector figures (Matplotlib / LaTeX / Illustrator / PowerPoint PDFs)',
    fileInputLabel: 'Select PDF file',
    changeFile: 'Change file',
    scanBtn: 'Scan PDF',
    scanningBtn: 'Scanning…',
    cancelBtn: 'Cancel',
    advancedOptions: 'Advanced options (page range / depth / PRNGs)',
    pagesLabel: 'Page range (blank = all pages)',
    pagesPlaceholder: 'e.g. 21-22 or 1,3,5-8',
    modeLabel: 'Scan depth',
    modeFast: 'Fast (seeds 0–2000, default)',
    modeDeep: 'Deep (seeds 0–10000, 5000 controls)',
    fftLabel: 'Enable arbitrary-offset FFT scan (slower, catches unaligned slices)',
    blindLogLabel: 'Blind log-axis scan for tickless plots (2/4/6 decades; ticked log axes invert automatically)',
    generatorsLabel: 'PRNG generators to scan',
    stageExtracting: 'Extracting PDF vector curves & axes…',
    stageScanning: 'Scanning PRNG seeds in parallel…',
    stageVerifying: 'Recovering formula & validating control seeds…',
    stageCrossChecking: 'Checking cross-figure copy & shift reuse…',
    stageDone: 'Scan complete',
    verdictConfirmed: 'Confirmed PRNG-Generated Curves Detected',
    verdictSuspicious: 'Suspicious Irregularities Detected',
    verdictNoHit: 'No Known PRNG Match or Curve Reuse Detected',
    summaryPages: 'Pages',
    summaryCurves: 'Vector curves',
    summaryConfirmed: 'Confirmed',
    summarySuspicious: 'Suspicious',
    summaryReuse: 'Reuse pairs',
    summaryTime: 'Elapsed',
    copyPy: 'Copy .py',
    copied: 'Copied ✓',
    downloadPy: 'Download .py',
    downloadMd: 'Export .md',
    rasterWarningTitle: 'Raster-image pages noticed',
    rasterWarningBody: (pages) =>
      `Pages [${pages.join(', ')}] contain PNG/JPEG raster images with no vector paths. Bitmap curve tracing is not covered in v1.`,
    mixedRasterWarningBody: (pages) =>
      `Pages [${pages.join(', ')}] contain embedded PNG/JPEG raster images alongside vector paths; bitmap-only plots on these pages are not covered in v1.`,
    sectionFlagged: 'Flagged PRNG Evidence',
    sectionConfirmed: 'Confirmed Synthetic Curves',
    sectionSuspicious: 'Suspicious Curves',
    sectionReuse: 'Cross-Figure Reuse & Shifts',
    sectionCode: 'Minimal Reproduction Code (Python)',
    sectionAllCurves: (count) => `All extracted vector curves (${count})`,
    toggleBarLabel: 'Toggle result sections',
    toggleConfirmed: 'Confirmed',
    toggleSuspicious: 'Suspicious',
    toggleReuse: 'Reuse pairs',
    toggleCode: 'Python code',
    toggleAllCurves: 'All curves',
    showMore: (remaining) => `Show more (${remaining} left)`,
    showAll: 'Show all',
    badgeConfirmed: 'Confirmed Synthetic',
    badgeSuspicious: 'Suspicious',
    badgeNoHit: 'No Hit',
    chartOverlay: 'Curve Fit Overlay',
    chartScatter: 'Noise Scatter (hit vs seed+1)',
    chartControlHist: 'Control-Seed |r| Distribution',
    legendExtracted: 'Extracted',
    legendFitted: 'Fitted',
    legendTrueSeed: 'Hit seed',
    legendNextSeed: 'seed+1',
    relIdentical: 'Identical Copy',
    relShift: 'Vertical Shift',
    relAffine: 'Affine Rescale',
    errorTitle: 'Scan failed',
    errorNoPdf: 'Please choose a PDF file first.',
    errorInvalidPages: 'Invalid page range. Use formats like 21-22 or 1,3,5-8.',
    errorNoGenerators: 'Select at least one PRNG generator.',
  },
};

export function stageLabel(messageKey: string, t: UiStrings): string {
  switch (messageKey) {
    case 'stage_extracting': return t.stageExtracting;
    case 'stage_scanning': return t.stageScanning;
    case 'stage_verifying': return t.stageVerifying;
    case 'stage_cross_checking': return t.stageCrossChecking;
    case 'stage_done': return t.stageDone;
    default: return t.scanningBtn;
  }
}
