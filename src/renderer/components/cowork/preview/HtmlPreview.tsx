// HTML 内建预览（「内置浏览器」）：iframe 直取 tianlai-file:// 自定义协议。
// 协议侧（主进程）有围栏校验 + MIME 白名单；iframe sandbox=allow-scripts 无
// allow-same-origin——页面脚本可运行（本地静态页/SPA 可交互）但拿不到宿主 origin。
// 相对资源（./style.css、./app.js、图片）自动按同协议解析，无需 srcDoc 注入。
import React from 'react';

interface HtmlPreviewProps {
  /** 文件绝对路径（围栏内） */
  filePath: string;
  /** 刷新序号：变化时通过 key 重挂 iframe 强制重载（流式任务中小赖可能正在改文件） */
  refreshSeq: number;
}

/** 绝对路径 → tianlai-file:/// URL（反斜杠转正斜杠；非 ASCII/空格由 encodeURI 转义） */
export const toTianlaiFileUrl = (filePath: string): string =>
  `tianlai-file:///${encodeURI(filePath.replace(/\\/g, '/'))}`;

const HtmlPreview: React.FC<HtmlPreviewProps> = ({ filePath, refreshSeq }) => {
  const src = toTianlaiFileUrl(filePath);
  return (
    <iframe
      key={`${src}|${refreshSeq}`}
      src={src}
      sandbox="allow-scripts"
      title="preview"
      className="h-full w-full border-0 bg-white"
    />
  );
};

export default HtmlPreview;
