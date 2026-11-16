// Word(.docx) 内建预览：docx-preview renderAsync 渲染（保真度高，含样式/表格/图片）。
// 老 .doc 二进制格式不支持——由 FilePreviewPane 分类拦截引导「用系统打开」，不进本组件。
import React, { useEffect, useRef, useState } from 'react';
import { renderAsync } from 'docx-preview';
import { i18nService } from '../../../services/i18n';
import { base64ToUint8 } from './base64';

interface DocxPreviewProps {
  /** 文件 base64（workspace:readFileBase64 通道） */
  base64: string;
}

const DocxPreview: React.FC<DocxPreviewProps> = ({ base64 }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const t = (k: string) => i18nService.t(k);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.innerHTML = '';
    setError(null);
    let cancelled = false;
    renderAsync(base64ToUint8(base64), container, undefined, { inWrapper: true })
      .then(() => {
        if (cancelled && container) container.innerHTML = '';
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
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

  return <div ref={containerRef} className="docx-preview-container h-full min-h-0 overflow-auto bg-white" />;
};

export default DocxPreview;
