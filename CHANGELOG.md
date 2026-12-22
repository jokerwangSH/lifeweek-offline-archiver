# 更新日志 (Changelog)

## v0.3.1 - 2026-12-22
- **修复**：优化 `isDuplicateDaodu` 导语去重逻辑，改为先后比对「完整正文」与「去图注正文」，兼顾 CMS 将“开篇图注 + 正文首段”一并截入导语，以及超长开篇图注挤出比对窗口的两种场景。

## v0.3.0 - 2026-12-22
- **稳定性与防误操作**：
  - `/article/<ID>` 文章详情页优先反查所属期号，屏蔽页内侧栏推荐的 `/api/magazine/<ID>` 资源记录干扰；
  - `PerformanceObserver` 改为先同步扫描再实时监听，避免重复回放；
  - 为正文直连与同源会话中继统一补齐超时控制（15s / 16s），并为单篇拉取新增最多 2 次礼貌退避重试；
  - 调整种子优先级为 `chapterList` → `aboutArticle` → `initialArtId`，降低断链乱序风险；
  - 工作台切换期号时彻底清理旧包、旧种子 ID、中继状态与左侧文章清单。
- **合规、排版与 EPUB 标准**：
  - 新增 `relayMode` 智能状态机，仅在初始探测阶段尝试一次中继，避免对未解锁篇目或播客产生双倍重复请求；
  - 修复 `feeType` 为空字符串时的解锁判定边界，细化含可见正文的未解锁条目提示文案；
  - XHTML 清洗新增 `<table>`、`<pre><code>`、`<dl>`、嵌套 `<li>` 与 `code`/`del`/`s`/`mark` 支持，剔除 `<p><br/></p>` 空白占位段并收敛连续 `<br/>`，修复图注 `alt` 二次转义，规范化 RFC 3986 链接编码（含 `{}` 转义）；
  - `extractPlainText` 增加数字实体码点范围与代理项安全校验；
  - `toc.ncx` 对齐 DAISY NCX 规范（同 `src` 父子节点共享 `playOrder`、统一 `np-art_XXX` ID）；
  - `BOOK_CSS` 移除白底黑字硬编码以兼容深色/护眼阅读模式；严格校验 `dc:date` 格式；
  - 图片下载与封面预览改为 HTTPS 优先、失败再降级 HTTP，按规范键跨协议去重，封面固定排首位，移除 `Content-Type` 兜底并严格仅凭魔数校验；
  - 单位期号补零（如 `第01期`），合刊斜杠转短横线（如 `第4-5期`），增强 `sanitizeFilename` 安全性；
  - `core/` 完全去除站点硬编码，由适配层传入 `uid` 与刊物名称；
  - `host_permissions` 覆盖 `https://*.lifeweek.com.cn/*` 与 `http://*.lifeweek.com.cn/*`。
- **交互体验与打包效率**：
  - 弹窗核验期号期间保持按钮可用，且不覆盖用户手动输入；
  - 工作台抓取期间实时刷新左侧清单与重试日志；
  - 使用 `localStorage` 记忆导出选项；基于 `chrome.downloads.onChanged` 与 `beforeunload` 精准释放 Blob URL；为「重新保存 EPUB」增加防连点锁；
  - `ZipBuilder` 新增重名条目抛错保护、DOS 年份上限钳制，并直接由分块数组构造 `Blob` 降低峰值内存拷贝。

## v0.2.1 - 2026-12-22
- 新增页面内往期切换识别（追踪 `/api/magazine/<ID>` 资源请求与页面可见期号信息），结合 `/api/magazine/periodical` 自动交叉校验纠偏。

## v0.2.0 - 2026-12-22
- 新增 `attrib=9` 图集/卡片栏目解析与卡片式渲染；
- 新增 `isDuplicateDaodu` 导语与正文首段去重。

## v0.1.0 - 2026-12-20
- 首个可用版本：完成 `core/` 与 `adapters/` 解耦架构、零依赖 streaming `CompressionStream` ZIP 打包、EPUB 3+2 混合构建及礼貌限速链表抓取。
