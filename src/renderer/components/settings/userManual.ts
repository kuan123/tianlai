// userManual —「帮助中心」离线 HTML 手册（三十一轮升级：左侧分组导航 + 右侧详情双栏，
// 整页覆盖主界面展示——头像菜单 → 帮助 → 帮助中心 / 设置 → 关于页同入口；原关于页
// 「操作文档」弹窗形态退役）。选 iframe srcDoc 而非调起本地浏览器：离线可用、
// dev/打包行为一致、无需处理打包资源路径。内容为应用全部功能的使用说明，
// 自包含无外链；锚点跳转不能靠 href="#id"——srcDoc iframe 内 fragment 导航会把
// 整页导航到 about:srcdoc#xx 冲掉 srcDoc 内容（点击即一片空白），故文末内联一段
// 脚本拦截导航点击改 scrollIntoView 平滑滚动。

export const USER_MANUAL_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>天籁 · 帮助中心</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; overflow: hidden;
    font-family: "Segoe UI", "Microsoft YaHei", -apple-system, sans-serif;
    line-height: 1.75; color: #2d2d35; background: #fafafa;
  }
  /* 左侧分组导航（sticky 整列独立滚动） */
  nav.side {
    width: 224px; flex-shrink: 0; height: 100%; overflow-y: auto;
    padding: 18px 12px 32px; border-right: 1px solid #e4e4ea; background: #f4f4f8;
  }
  nav.side .brand { font-size: 15px; font-weight: 600; padding: 2px 10px 10px; }
  nav.side .brand .sub { display: block; font-size: 11px; font-weight: 400; color: #8a8a95; }
  nav.side .group { margin: 14px 8px 4px; font-size: 11px; color: #8a8a95; letter-spacing: 1px; }
  nav.side a {
    display: block; padding: 4px 10px; border-radius: 6px; font-size: 13px;
    color: #3b6ef5; text-decoration: none;
  }
  nav.side a:hover { background: #e9edfd; text-decoration: underline; }
  /* 右侧详情（单页滚动，锚点平滑跳转）：inner 与 main 同宽自适应（无 max-width 限制） */
  main {
    flex: 1; height: 100%; overflow-y: auto; scroll-behavior: smooth;
    padding: 28px 44px 72px;
  }
  h1 { font-size: 24px; margin: 0 0 4px; }
  .subtitle { color: #8a8a95; font-size: 13px; margin-bottom: 20px; }
  h2 { font-size: 19px; margin: 40px 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e4e4ea; scroll-margin-top: 12px; }
  h2 .num { color: #d97706; margin-right: 8px; font-size: 15px; }
  h3 { font-size: 15px; margin: 20px 0 8px; }
  p { margin: 8px 0; font-size: 14px; }
  ul, ol { margin: 8px 0; padding-left: 22px; font-size: 14px; }
  li { margin: 4px 0; }
  kbd {
    display: inline-block; padding: 1px 7px; margin: 0 2px;
    border: 1px solid #d4d4dc; border-bottom-width: 2px; border-radius: 5px;
    background: #fff; font-size: 12px; font-family: Consolas, monospace;
  }
  .tip {
    background: #fff7e8; border-left: 3px solid #e8a33d; border-radius: 6px;
    padding: 8px 14px; margin: 10px 0; font-size: 13px; color: #6b5b3e;
  }
  .warn {
    background: #fdeeee; border-left: 3px solid #d64541; border-radius: 6px;
    padding: 8px 14px; margin: 10px 0; font-size: 13px; color: #7a3b39;
  }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 13.5px; }
  th, td { border: 1px solid #e4e4ea; padding: 6px 10px; text-align: left; }
  th { background: #f1f1f6; }
  @media (prefers-color-scheme: dark) {
    body { color: #e6e6ee; background: #1e1e26; }
    nav.side { border-right-color: #3a3a46; background: #23232c; }
    nav.side a { color: #7aa2ff; }
    nav.side a:hover { background: #2c2c3a; }
    h2 { border-bottom-color: #3a3a46; }
    .tip { background: #33290f; color: #d8c9a5; }
    .warn { background: #3a1f1e; color: #e3b6b4; }
    th { background: #2b2b36; }
    th, td { border-color: #3a3a46; }
    kbd { background: #2b2b36; border-color: #4a4a58; }
  }
</style>
</head>
<body>

<nav class="side">
  <div class="brand">天籁 · 帮助中心<span class="sub">桌面 AI 语音助手 · 离线手册</span></div>
  <div class="group">基础</div>
  <a href="#s1">1. 应用简介</a>
  <a href="#s2">2. 快速上手</a>
  <a href="#s3">3. 界面与导航</a>
  <a href="#s4">4. 账号及登录</a>
  <div class="group">对话与任务</div>
  <a href="#s5">5. 小赖智能会话</a>
  <a href="#s6">6. 会话文件浏览与预览</a>
  <a href="#s7">7. 定时任务</a>
  <a href="#s8">8. 记忆</a>
  <div class="group">效率工具</div>
  <a href="#s9">9. 语音输入</a>
  <a href="#s10">10. 会议模式</a>
  <a href="#s11">11. 文本便签</a>
  <a href="#s12">12. 剪贴板历史</a>
  <a href="#s13">13. 全局搜索</a>
  <a href="#s14">14. 功能列表</a>
  <a href="#s15">15. 语音历史时间线</a>
  <a href="#s16">16. 周报生成</a>
  <div class="group">集成平台</div>
  <a href="#s17">17. 技能与 MCP</a>
  <a href="#s18">18. CLI 工具监控</a>
  <a href="#s19">19. 邮箱</a>
  <a href="#s20">20. 语音 MCP 服务</a>
  <div class="group">个性化</div>
  <a href="#s21">21. 虚拟人形象</a>
  <div class="group">参考</div>
  <a href="#s22">22. 设置总览</a>
  <a href="#s23">23. 数据与隐私</a>
  <a href="#s24">24. 常见问题</a>
</nav>

<main>
<div class="inner">

<h1>天籁 · 帮助中心</h1>
<div class="subtitle">桌面 AI 语音助手使用手册 · 离线版</div>

<h2 id="s1"><span class="num">01</span>应用简介</h2>
<p>天籁是一款运行在 Windows 桌面的 AI 语音助手。核心能力：</p>
<ul>
  <li><b>语音输入</b>：全局快捷键随时唤起，说的话实时转成文字，智能改写后自动填入当前焦点输入框；</li>
  <li><b>AI 任务会话</b>：内置智能助手「小赖」，可执行文件读写、命令执行、联网查询等任务，支持技能（Skills）与 MCP 扩展；</li>
  <li><b>虚拟人形象</b>：桌面右下角常驻虚拟形象，任务进展、提醒播报可视化呈现；</li>
  <li><b>记录与回顾</b>：语音历史时间线、事项归类、周报生成；</li>
  <li><b>效率工具</b>：文本便签、剪贴板历史、全局搜索、功能列表、定时任务；</li>
  <li><b>办公集成</b>：邮箱收发查看。</li>
</ul>

<h2 id="s2"><span class="num">02</span>快速上手</h2>
<ol>
  <li>启动应用后在登录门确认本地登录（见第 4 节），进入 <b>设置 → 模型</b> 配置大模型 API（API Key、Base URL、模型名），点击「检查配置」验证连通；</li>
  <li>按 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> 试试语音输入：说话 → 停顿后自动改写 → 文字出现在当前输入框；</li>
  <li>在主窗口输入框直接给小赖下达任务，例如「帮我总结这个目录下的代码」。</li>
</ol>
<div class="tip">所有全局快捷键如与其他软件冲突会自动降级到候选键位，实际生效键位以「设置 → 快捷键」显示为准。</div>

<h2 id="s3"><span class="num">03</span>界面与导航</h2>
<h3>主窗口布局</h3>
<ul>
  <li><b>左侧导航栏</b>：小赖、事项、时间线、邮箱、内部任务、定时任务，以及「更多」分组（技能 / MCP）；</li>
  <li><b>主内容区</b>：当前视图内容，圆角卡片承载。</li>
</ul>
<h3>侧栏折叠</h3>
<ul>
  <li>侧栏顶部为天籁 logo + 「天籁」品牌区，点右侧收起按钮折叠为窄图标栏（不隐藏），主导航以大图标直达，名称悬停提示可见；</li>
  <li>折叠态顶部只显示天籁 logo，点 logo 即恢复展开。</li>
</ul>
<h3>头像菜单</h3>
<ul>
  <li>侧栏底部头像 + 登录名，点击在<b>头像上方</b>弹出账号菜单；</li>
  <li>菜单结构：登录名 → 账号及登录 / 设置 → 帮助（悬停在右侧展开子菜单：<b>帮助中心</b>、<b>导出日志</b>）→ 退出登录；</li>
  <li>折叠态点底部头像弹出同样的菜单。</li>
</ul>
<h3>帮助中心</h3>
<ul>
  <li>入口一：头像菜单 → 帮助 → 帮助中心；</li>
  <li>入口二：设置 → 关于页底部「帮助中心」链接；</li>
  <li>打开后以整页视图覆盖主界面（左侧导航 + 右侧详情），点右上角 × 返回原界面。</li>
</ul>

<h2 id="s4"><span class="num">04</span>账号及登录</h2>
<p>头像菜单 → 账号及登录。这里是全部登录凭据的统一管理处，各功能页检测到未登录会直接跳转过来。</p>
<h3>账号卡</h3>
<ul>
  <li>展示当前登录头像（姓名首字圆形占位）、姓名与「本地登录」徽章；</li>
  <li>「退出登录」回到登录门，语义与头像菜单底部一致。</li>
</ul>
<h3>用量统计</h3>
<ul>
  <li>一行五格：累积 token 数、token 使用峰值（单日合计的峰值）、最长任务用时、最长连续天数、当前连续天数；</li>
  <li>数据来自本机会话记录的逐轮用量汇总（token 含输入/输出/缓存读写），完全本地统计、不上传；</li>
  <li>连续天数按「当天有过任意会话消息」计算；用量明细自记录功能上线起累积，更早的会话仅参与连续天数。</li>
</ul>
<h3>登录信息</h3>
<table>
  <tr><th>服务</th><th>登录方式</th><th>说明</th></tr>
  <tr><td>邮箱</td><td>IMAP/SMTP 账号配置</td><td>表单内嵌，可测试连通性</td></tr>
</table>

<h2 id="s5"><span class="num">05</span>小赖智能会话</h2>
<p>主窗口即小赖会话界面，直接输入文字或语音下达任务。</p>
<ul>
  <li><b>任务执行</b>：小赖可以读写文件、执行命令、查询网络，执行过程实时展示；</li>
  <li><b>权限确认</b>：涉及敏感操作（写文件、执行命令）时会弹出确认，可配置自动放行范围；</li>
  <li><b>语音交互</b>：开启语音模式后可用语音对话，回复自动 TTS 播报（虚拟人同步口型）；进入时默认<b>任务模式</b>（可直接交代事情执行，设置 → 语音与对话 → 语音管理可改为聊天模式），通话中说「进入聊天模式 / 进入任务模式」随时切换；全局快捷键 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> 随时开/停语音模式（全屏舞台、桌宠隐藏时同样可用）；全屏舞台期右键菜单「显示通话内容」可开关右侧对话面板——你说的话流式上屏、小赖的回复逐段显示，展示从本次开启语音模式到当前的全部对话；</li>
  <li><b>输入框语音输入</b>：输入框麦克风按钮可直接语音输入——与全局语音输入同引擎（实时转写回填输入框，再点一次结束收尾，智能改写随语音设置）；任务执行中发送按钮自动收起，Enter 仍可直接发送追加指令，终止任务用红色停止按钮；</li>
  <li><b>任务卡</b>：任务运行时虚拟人头顶显示任务卡（标题+当前执行的工具），可从卡片右侧终止任务——接听语音键仅小赖主窗任务有（语音通话管线在主窗会话上）；内部任务（定时任务/IM机器人）只显示终止键；</li>
  <li><b>会话历史</b>：侧边栏时间线查看历史会话，可继续上次任务。</li>
</ul>

<h2 id="s6"><span class="num">06</span>会话文件浏览与预览</h2>
<p>会话页侧边的工作区文件树：以会话工作目录为根浏览项目文件，点击文件直接在内建预览器打开。</p>
<ul>
  <li><b>支持格式</b>：文本/代码、图片、HTML、Office 文档（pptx / xlsx / docx）；超大文本自动分级截断防止卡顿；</li>
  <li><b>安全围栏</b>：预览经应用内部协议限定在会话目录内，任意路径不可越权读取；</li>
  <li>预览出错有兜底页，不会白屏；渲染层异常会记录到运行日志。</li>
</ul>

<h2 id="s7"><span class="num">07</span>定时任务</h2>
<p>侧边栏「定时任务」入口，支持三种触发模式：</p>
<table>
  <tr><th>模式</th><th>说明</th><th>示例</th></tr>
  <tr><td>定时（once）</td><td>指定一次性时间执行</td><td>今天 18:00 提醒我发日报</td></tr>
  <tr><td>周期（interval）</td><td>按固定间隔重复</td><td>每 2 小时执行一次巡检脚本</td></tr>
  <tr><td>Cron</td><td>标准 cron 表达式</td><td>0 9 * * 1-5（工作日 9 点）</td></tr>
</table>
<ul>
  <li>任务内容即一段给小赖的指令，到点自动创建会话执行；</li>
  <li>支持启停、手动运行、停止、在任务详情查看运行记录；</li>
  <li>全局执行历史与各来源任务的执行情况统一在侧栏「<b>内部任务</b>」视图查看：左栏为关联会话（最近运行）列表，可按来源筛选（定时任务 / IM 机器人）；点击会话条目，中栏以对话流形式展示该次执行的交互过程（类小赖主会话界面，思考折叠、工具调用摘要行内可见）；右上角「任务轨迹」按钮按需展开右栏轨迹抽屉（默认收起，展示轮次/工具调用/耗时/token 汇总）；定时任务详情的运行历史（整行可点）与执行中任务头部的「查看执行记录」——点击均跳转至此并<b>自动定位选中</b>对应运行（左栏列表滚动到该行高亮、中栏立即显示对话流）；选中<b>运行中</b>的条目，摘要条出现红色「<b>终止</b>」按钮——停止该会话并将本次运行收口为失败（原因「手动终止」，终态不被迟到的完成回调覆盖）；</li>
  <li>定时任务运行时也会在虚拟人头顶显示进度卡（只展示，不可交互）。</li>
</ul>

<h2 id="s8"><span class="num">08</span>记忆</h2>
<p>设置 → 语音与对话 → 记忆。</p>
<ul>
  <li><b>自动提取</b>：会话过程中自动沉淀重要信息（偏好、事实、约定）为记忆条目；</li>
  <li><b>注入使用</b>：记忆会在后续任务中自动作为上下文参考；</li>
  <li><b>手动管理</b>：支持搜索、新增、编辑、删除记忆条目；</li>
  <li>可开关记忆功能与 LLM 判定（提高提取质量，消耗少量模型调用）。</li>
</ul>

<h2 id="s9"><span class="num">09</span>语音输入</h2>
<p>快捷键 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> 开始 / 结束一段语音输入（浮层上点麦克风圆圈也可结束——悬停圆圈变红即停止示意）。</p>
<ul>
  <li><b>实时转写</b>：说话过程中浮层实时显示识别文本；</li>
  <li><b>智能改写</b>：停顿结束后大模型自动整理口语（去语气词、加标点、修错别字），改写结果自动输入到当前焦点输入框；</li>
  <li><b>多语言</b>：中文/英文自动识别；</li>
  <li>开启虚拟形象后，语音输入界面显示在虚拟人底部的语音条上，不遮挡当前工作区。</li>
</ul>
<p>相关设置：设置 → 语音与对话 → 语音管理（语音模式默认进入、降噪、改写开关、语言等）。</p>

<h2 id="s10"><span class="num">10</span>会议模式</h2>
<p>快捷键 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd> 开启 / 停止会议录音。</p>
<ul>
  <li>适合多人会议场景：系统声音与麦克风双通道同时录制；</li>
  <li>录音结束后自动转写并生成会议纪要，进入语音历史时间线；</li>
  <li>可在设置中配置会议录音的处理方式。</li>
</ul>

<h2 id="s11"><span class="num">11</span>文本便签</h2>
<p>快捷键 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> 打开便签窗口。</p>
<ul>
  <li>随时记录想法，支持语音转文字录入；</li>
  <li>便签内容自动保存，并参与全局搜索；</li>
</ul>

<h2 id="s12"><span class="num">12</span>剪贴板历史</h2>
<p>快捷键 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> 打开剪贴板历史面板。</p>
<ul>
  <li>自动记录复制过的文本，集中回看与再次复制；</li>
  <li>支持搜索过滤；</li>
  <li>可在设置中一键清空历史。</li>
</ul>

<h2 id="s13"><span class="num">13</span>全局搜索</h2>
<p>全局搜索面板汇集应用内全部数据源：语音记录、便签、事项、剪贴板历史等，一处搜索全部命中。实际快捷键见「设置 → 快捷键」。</p>

<h2 id="s14"><span class="num">14</span>功能列表</h2>
<p>快捷键 <kbd>Win</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> 打开功能列表（Hub）。</p>
<ul>
  <li>列出应用全部功能的入口卡片，点击直达；</li>
  <li>免记快捷键：语音输入、会议模式、便签、剪贴板、全局搜索等都可从这里唤起。</li>
</ul>

<h2 id="s15"><span class="num">15</span>语音历史时间线</h2>
<p>侧边栏「时间线」。</p>
<ul>
  <li>日历视图浏览每天的语音记录与便签，点击条目查看全文、回放录音；</li>
  <li><b>事项归类</b>：大模型自动把语音记录归类到「事项」，事项持有摘要与总结（问题/要点/决策/待办）；</li>
  <li><b>多主题拆分</b>：一段录音包含多个主题时自动拆分并各归各事项；</li>
  <li>记录默认保留 30 天，可删除单条或配置录音存储位置（防 C 盘占满）。</li>
</ul>

<h2 id="s16"><span class="num">16</span>周报生成</h2>
<p>基于一周的语音记录与事项，一键生成工作周报；生成成功自动存档，可载入历史周报查看或删除。</p>

<h2 id="s17"><span class="num">17</span>技能与 MCP</h2>
<h3>技能（Skills）</h3>
<ul>
  <li>侧边栏「更多 → 技能」管理已安装技能（启停/删除/详情）；</li>
  <li>技能安装后在会话中自动路由生效，也可在发起任务时手动指定；</li>
  <li>支持本地技能目录管理，可同步到本机 Claude Code / Codex 的技能目录。</li>
</ul>
<h3>MCP 服务器</h3>
<ul>
  <li>「更多 → MCP」管理 MCP 服务器（新增/编辑/启停），统一扩展小赖的工具面；</li>
  <li>支持从市场一键导入 MCP 配置；</li>
  <li>「已安装」页只读扫描本机其他工具（Claude Code / Claude Desktop / Codex / Cursor）配置文件里的 MCP server，集中查看。</li>
</ul>

<h2 id="s18"><span class="num">18</span>CLI 工具监控</h2>
<p>在终端里使用 Claude Code / Codex 等 CLI AI 工具时，天籁可实时感知并展示：</p>
<ul>
  <li>CLI 每轮任务在虚拟人头顶生成任务卡，展示当前调用的工具与进展；</li>
  <li>与应用内任务区分展示（外部 CLI 任务卡无电话/终止按钮）；</li>
  <li>在设置的「外部工具监听」中可查看接入状态与 Hook 安装情况。</li>
</ul>

<h2 id="s19"><span class="num">19</span>邮箱</h2>
<p>侧边栏「邮箱」。IMAP 账号配置后即为三栏邮件客户端：</p>
<ul>
  <li><b>三栏视图</b>：左（关注聚合 + 目录树）/ 中（列表）/ 右（详情），详情支持 HTML 渲染（远程图片默认拦截、可按封放行）与附件另存；</li>
  <li><b>账号配置</b>：账号及登录页（推荐）或邮箱页右上角 ⚙ 抽屉，含常用服务商预填与连通性测试；</li>
  <li><b>关注目录</b>：⚙ 抽屉勾选关注的目录，「关注聚合」合并展示并按 Message-ID 去重；</li>
  <li><b>新邮件播报</b>：关注目录来信虚拟人语音播报摘要；</li>
  <li><b>归档与提炼</b>：邮件可归档进事项（时间线三源之一）；可开定时批量提炼日报。</li>
</ul>
<div class="tip">邮件正文仅在你主动使用摘要/提炼功能时发往所配 LLM 端点，边界以配置页提示为准。</div>

<h2 id="s20"><span class="num">20</span>语音 MCP 服务</h2>
<p>设置 → 语音与对话 → 语音 MCP。</p>
<ul>
  <li>把本机语音历史/事项以只读 MCP 接口暴露给本机其他 AI 工具（如 Claude Code）；</li>
  <li>默认关闭；开启后生成访问 Token，可按工具粒度启停。</li>
</ul>

<h2 id="s21"><span class="num">21</span>虚拟人形象</h2>
<p>设置 → 基础 → 形象，或设置 → 语音与对话 → 形象管理（形象类型、动作、隐藏策略）。</p>
<ul>
  <li><b>形象类型</b>：仿真 VRM 模型或卡通宠物，支持导入自定义模型；</li>
  <li><b>交互</b>：按住拖动改变位置；点击身体不同部位有不同反应；右键打开菜单；</li>
  <li><b>鼠标穿透</b>：形象区域外的透明部分不挡住下层应用，鼠标可直接点穿；悬停可交互区域自动切换为可点击；</li>
  <li><b>任务卡</b>：任务运行时常显在头顶，多任务叠层，点击切换置前；</li>
  <li><b>底部语音条</b>：悬停出现，集齐语音输入、会议模式、便签、剪贴板历史、功能列表五个快捷入口；录音中常显并实时显示转写文本；</li>
  <li><b>空闲动作</b>：可开启空闲随机舞蹈（全动作库轮播，一轮不重复）；</li>
  <li><b>自动隐藏</b>：长时间无交互自动挥手隐藏（时长可配）。</li>
</ul>

<h2 id="s22"><span class="num">22</span>设置总览</h2>
<table>
  <tr><th>分组</th><th>内容</th></tr>
  <tr><td>基础</td><td>通用（主题/语言/开机自启/代理）、模型、形象、音色（离线 piper 音色清单 + 豆包在线合成凭据与音色试听）、ASR 模型（识别引擎清单 + 热词公共配置）</td></tr>
  <tr><td>语音与对话</td><td>角色、语音对话、语音管理、语音 MCP、提醒（形象基础开关 + 外部工具监听）、记忆</td></tr>
  <tr><td>其他</td><td>快捷键、关于（版本信息）；帮助中心与导出日志在头像菜单 → 帮助</td></tr>
</table>

<h2 id="s23"><span class="num">23</span>数据与隐私</h2>
<ul>
  <li>语音录音与记录仅保存在本机（默认保留 30 天，到期自动清理）；</li>
  <li>全部用户数据（设置、语音历史、事项、录音、会话记录等）统一存放在「用户数据目录」，安装时可自定义位置，重装换目录时整体迁移；</li>
  <li>卸载应用时可在卸载界面选择「删除缓存数据 / 录音文件」一并清理；</li>
  <li>账号及登录页的用量统计完全本地计算，不上传任何数据。</li>
</ul>
<div class="warn">导出日志（头像菜单 → 帮助 → 导出日志）会包含运行日志用于问题排查，请勿将含敏感信息的日志随意分发给他人。</div>

<h2 id="s24"><span class="num">24</span>常见问题</h2>
<h3>语音输入没反应？</h3>
<p>检查快捷键是否被其他软件占用（设置 → 快捷键查看实际生效键位）；确认麦克风权限与默认录音设备。</p>
<h3>任务执行报「配置无效」？</h3>
<p>到设置 → 模型重新检查 API 配置（Key 过期、Base URL 不可达都会报此错）。</p>
<h3>虚拟人挡住了屏幕内容？</h3>
<p>形象区域外的透明部分本就点击穿透；也可拖动到其他位置，或在形象管理中调小尺寸/缩短自动隐藏时长。</p>
<h3>快捷键与游戏/其他软件冲突？</h3>
<p>应用会自动降级到候选键位，以设置 → 快捷键显示的实际键位为准。</p>

</div>
</main>

<script>
// srcDoc iframe 内 <a href="#id"> 的 fragment 导航会把整页导航到
// about:srcdoc#id 冲掉 srcDoc 内容（点击后一片空白）——拦截导航点击，
// 改为目标元素 scrollIntoView 平滑滚动（h2 已设 scroll-margin-top）
  document.querySelectorAll('nav.side a[href^="#"]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      var id = a.getAttribute('href').slice(1);
      var el = document.getElementById(id);
      if (el) { e.preventDefault(); el.scrollIntoView({ behavior: 'smooth' }); }
    });
  });
</script>

</body>
</html>
`;
