// 预览器错误边界：预览器渲染期异常只降级为预览面板内的错误卡片（重试/关闭），
// 不再把整棵 React 树卸成白屏。仅包 FilePreviewPane（文件内容面不可信、低频高危），
// 不引入全局边界。注意：effect 内抛错不归边界管——各预览器 effect 已自行 try/catch。
import React from 'react';
import { i18nService } from '../../../services/i18n';

interface PreviewErrorBoundaryProps {
  children: React.ReactNode;
  /** 切换文件即重置边界（新文件重走预览器） */
  fileKey: string;
  /** 关闭预览回对话态 */
  onReset: () => void;
}

interface PreviewErrorBoundaryState {
  error: Error | null;
}

class PreviewErrorBoundary extends React.Component<PreviewErrorBoundaryProps, PreviewErrorBoundaryState> {
  state: PreviewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): PreviewErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[FilePreview] renderer crashed:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: PreviewErrorBoundaryProps) {
    if (prevProps.fileKey !== this.props.fileKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <span className="max-w-[80%] break-all text-sm text-red-500">
            {i18nService.t('workspaceOpenFailed')}: {this.state.error.message}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="rounded-lg bg-claude-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-claude-accentHover"
            >
              {i18nService.t('workspaceRetry')}
            </button>
            <button
              type="button"
              onClick={this.props.onReset}
              className="rounded-lg border dark:border-claude-darkBorder border-claude-border px-3 py-1.5 text-xs dark:text-claude-darkText text-claude-text transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
            >
              {i18nService.t('close')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default PreviewErrorBoundary;
