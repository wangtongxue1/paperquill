import React from 'react';

interface Props {
  children: React.ReactNode;
  /** 出错时展示的区域名，如「笔记列表」「编辑器」。 */
  label?: string;
  /** 点「恢复默认视图」时的回调，用于把导航拨回安全状态。 */
  onReset?: () => void;
}

interface State {
  error: Error | null;
}

/**
 * 局部错误边界：一处渲染崩溃只降级该区域，不带走整个应用。
 * 存档损坏的全屏处理在 App 的 fatalError 分支，与这里互补。
 */
export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // 中文日志方便用户反馈时直接粘贴
    console.error(`[纸间笔记] ${this.props.label || '界面'}渲染出错：`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const title = this.props.label ? `${this.props.label}出错了` : '界面出错了';
    return (
      <div className="boundary" role="alert">
        <h3>{title}</h3>
        <p className="muted">{String(error?.message || error)}</p>
        <div className="boundary__acts">
          <button className="btn btn--primary" onClick={() => this.setState({ error: null })}>
            重试
          </button>
          <button
            className="btn btn--ghost"
            onClick={() => {
              this.setState({ error: null });
              this.props.onReset?.();
            }}
          >
            恢复默认视图
          </button>
        </div>
      </div>
    );
  }
}
