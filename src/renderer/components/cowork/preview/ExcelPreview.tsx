// Excel/CSV 内建预览：SheetJS 解析 base64 → HTML 表格。
// 多 sheet tab 切换；保留合并单元格（colSpan/rowSpan）；行/列截断（2000 行 / 100 列）只读展示。
import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { i18nService } from '../../../services/i18n';
import { base64ToUint8 } from './base64';

const MAX_ROWS = 2000;
const MAX_COLS = 100;

interface ExcelPreviewProps {
  /** 文件 base64（workspace:readFileBase64 通道，扩展名白名单已在主进程校验） */
  base64: string;
  /** .csv 文件：Excel/WPS 中文环境默认存 GBK（无 BOM），SheetJS 按字节解析会乱码——
   *  先按 UTF-8 严格→GBK 回退解成文本（与主进程 readText 同策略）再交给 SheetJS */
  isCsv?: boolean;
}

/** 字节 → 文本：UTF-8 严格优先，失败回退 GBK；两者都非法返回 null（按字节直读兜底） */
const decodeCsvText = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* 非 UTF-8，试 GBK */ }
  try {
    return new TextDecoder('gbk', { fatal: true }).decode(bytes);
  } catch { /* 非法 GBK 也排除 */ }
  return null;
};

interface ParsedSheet {
  rows: string[][];
  totalRows: number;
  totalCols: number;
  /** 被合并单元格覆盖（非左上角）的 r:c 键，渲染时跳过 */
  covered: Set<string>;
  /** 左上角单元格 → 跨度 */
  mergeAt: Map<string, { colSpan: number; rowSpan: number }>;
}

const parseSheet = (ws: XLSX.WorkSheet): ParsedSheet => {
  const allRows = XLSX.utils.sheet_to_json<string[]>(ws, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false,
  });
  const covered = new Set<string>();
  const mergeAt = new Map<string, { colSpan: number; rowSpan: number }>();
  for (const merge of (ws['!merges'] ?? []) as XLSX.Range[]) {
    mergeAt.set(`${merge.s.r}:${merge.s.c}`, {
      colSpan: merge.e.c - merge.s.c + 1,
      rowSpan: merge.e.r - merge.s.r + 1,
    });
    for (let r = merge.s.r; r <= merge.e.r; r++) {
      for (let c = merge.s.c; c <= merge.e.c; c++) {
        if (r !== merge.s.r || c !== merge.s.c) covered.add(`${r}:${c}`);
      }
    }
  }
  const totalCols = allRows.reduce((max, row) => Math.max(max, row.length), 0);
  const rows = allRows.slice(0, MAX_ROWS).map((row) => row.slice(0, MAX_COLS));
  return { rows, totalRows: allRows.length, totalCols, covered, mergeAt };
};

const ExcelPreview: React.FC<ExcelPreviewProps> = ({ base64, isCsv }) => {
  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeSheet, setActiveSheet] = useState(0);
  const t = (k: string) => i18nService.t(k);

  useEffect(() => {
    try {
      if (isCsv) {
        const text = decodeCsvText(base64ToUint8(base64));
        // 解码失败（两编码都非法）按字节直读，交给 SheetJS 用自身逻辑兜底
        setWorkbook(text !== null ? XLSX.read(text, { type: 'string' }) : XLSX.read(base64, { type: 'base64' }));
      } else {
        setWorkbook(XLSX.read(base64, { type: 'base64' }));
      }
      setActiveSheet(0);
      setError(null);
    } catch (err) {
      setWorkbook(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [base64, isCsv]);

  const parsed = useMemo(() => {
    if (!workbook) return null;
    const sheetName = workbook.SheetNames[activeSheet];
    const ws = sheetName ? workbook.Sheets[sheetName] : undefined;
    return ws ? parseSheet(ws) : null;
  }, [workbook, activeSheet]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-red-500">
        {t('workspaceOpenFailed')}: {error}
      </div>
    );
  }
  if (!workbook || !parsed) {
    return (
      <div className="flex h-full items-center justify-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
        {t('workspaceLoading')}
      </div>
    );
  }
  if (parsed.rows.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
        {t('workspaceEmptyFile')}
      </div>
    );
  }

  const cellClass = 'border dark:border-claude-darkBorder/70 border-claude-border/70 px-2 py-1 text-xs whitespace-nowrap dark:text-claude-darkText text-claude-text';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* sheet 标签页（多 sheet 时显示） */}
      {workbook.SheetNames.length > 1 && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b dark:border-claude-darkBorder border-claude-border px-3 pt-2">
          {workbook.SheetNames.map((name, index) => (
            <button
              key={name}
              type="button"
              onClick={() => setActiveSheet(index)}
              className={`rounded-t-lg px-3 py-1 text-xs transition-colors ${
                index === activeSheet
                  ? 'bg-claude-accent/10 font-medium text-claude-accent'
                  : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {(parsed.totalRows > MAX_ROWS || parsed.totalCols > MAX_COLS) && (
        <div className="shrink-0 px-3 py-1 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {t('workspaceSheetTruncated').replace('{n}', String(MAX_ROWS))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="border-collapse">
          <tbody>
            {parsed.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => {
                  if (parsed.covered.has(`${r}:${c}`)) return null;
                  const span = parsed.mergeAt.get(`${r}:${c}`);
                  return (
                    <td
                      key={c}
                      colSpan={span?.colSpan}
                      rowSpan={span?.rowSpan}
                      className={cellClass}
                    >
                      {cell}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default ExcelPreview;
