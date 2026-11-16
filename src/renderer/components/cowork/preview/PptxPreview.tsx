// PPT(.pptx) 内建预览：pptx-preview 渲染（逐页 HTML，保真度中上）。
// 老 .ppt 二进制格式不支持——由 FilePreviewPane 分类拦截引导「用系统打开」，不进本组件。
import React, { useEffect, useRef, useState } from 'react';
import { init } from 'pptx-preview';
import JSZip from 'jszip';
import { i18nService } from '../../../services/i18n';
import { base64ToUint8 } from './base64';

interface PptxPreviewProps {
  /** 文件 base64（workspace:readFileBase64 通道，扩展名白名单已在主进程校验） */
  base64: string;
}

/**
 * 修复非标 pptx：部分工具（如 WPS）保存时 [Content_Types].xml 会残留指向 zip 内
 * 不存在部件的僵尸 Override（实测有文件声明了 slideMaster2.xml 但包里没有）。
 * pptx-preview 按 Content_Types 枚举部件，读到不存在的部件抛错且被其 load 整体
 * 吞掉——slide/layout 全部跳过、preview() 却照常 resolve，表现为零报错的空白面板。
 * 预检：有僵尸 Override 就剥掉重打包再预览；没有则原 buffer 直传（零改动）。
 */
const repairPptxContentTypes = async (buffer: ArrayBuffer): Promise<ArrayBuffer> => {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const names = new Set(Object.keys(zip.files));
    const entry = zip.file('[Content_Types].xml');
    if (!entry) return buffer;
    const raw = await entry.async('text');
    const overrides = [...raw.matchAll(/ PartName="([^"]+)" ContentType="[^"]+"/g)]
      .map((match) => match[1]);
    const missing = overrides.filter((part) => !names.has(part.replace(/^\//, '')));
    if (missing.length === 0) return buffer;
    let fixed = raw;
    for (const part of missing) {
      fixed = fixed.replace(
        new RegExp(`<Override [^>]*PartName="${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`),
        '',
      );
    }
    zip.file('[Content_Types].xml', fixed);
    return await zip.generateAsync({ type: 'arraybuffer' });
  } catch {
    // 修复自身失败按原文件走（由预览器报错）
    return buffer;
  }
};

const PptxPreview: React.FC<PptxPreviewProps> = ({ base64 }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const t = (k: string) => i18nService.t(k);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.innerHTML = '';
    setError(null);
    let cancelled = false;
    // 页画布按容器宽度自适应（上限 960），窄容器不横向溢出；页宽之外库内自行等比
    const width = Math.max(320, Math.min(960, container.clientWidth || 960));
    (async () => {
      try {
        const previewer = init(container, { width });
        // 库默认把 wrapper 画成「黑色舞台」：#000 底 + 定宽定高 + 内部滚动，幻灯片（白底、
        // margin auto 居中）填不满的空隙全露黑。改透明自适应、滚动交给外层容器
        const stage = container.querySelector<HTMLElement>('.pptx-preview-wrapper');
        if (stage) {
          stage.style.background = 'transparent';
          stage.style.width = '100%';
          stage.style.height = 'auto';
          stage.style.overflow = 'visible';
        }
        const buffer = await repairPptxContentTypes(base64ToUint8(base64).buffer as ArrayBuffer);
        const result = (await previewer.preview(buffer)) as { slides?: unknown[] } | null;
        // 库合同缺口：部件枚举失败时 preview() 也 resolve（slides 空）——兜底转错误态，
        // 不能让「零报错空白面板」再出现
        if (!cancelled && !result?.slides?.length) {
          setError(i18nService.t('workspacePptxNoSlides'));
        }
      } catch (err) {
        console.error('[PptxPreview] render failed:', err);
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [base64]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-red-500">
        {t('workspaceOpenFailed')}: {error}
      </div>
    );
  }

  return <div ref={containerRef} className="h-full min-h-0 overflow-auto bg-white px-4 py-4" />;
};

export default PptxPreview;
