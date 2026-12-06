import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  moduleName?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering fault inside module.',
    };
  }

  public componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Fault contained cleanly inside ErrorBoundary fallback card
  }

  private handleRecover = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const label = this.props.moduleName ?? 'FinOps Module';

    if (this.props.compact) {
      return (
        <div
          role="alert"
          className="h-full min-h-[180px] rounded-lg border border-[#F43F5E]/40 bg-[#0F172A] p-5 flex flex-col items-center justify-center text-center gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-[#F43F5E]" strokeWidth={1.75} />
          <div className="space-y-1 max-w-md">
            <div className="text-xs font-semibold text-[#F1F5F9]">{label} Interrupted</div>
            <p className="text-[11px] font-mono text-[#94A3B8] break-words">{this.state.errorMessage}</p>
          </div>
          <button
            type="button"
            onClick={this.handleRecover}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-md transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Recover Module</span>
          </button>
        </div>
      );
    }

    return (
      <section role="alert" className="finops-card rounded-lg p-8 border border-[#F43F5E]/40">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-md bg-[#F43F5E]/15 border border-[#F43F5E]/30 text-[#F43F5E] shrink-0">
              <AlertTriangle className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <div className="space-y-1">
              <div className="text-xs font-medium text-[#F43F5E]">Contained Fault Boundary</div>
              <h3 className="text-base font-semibold text-[#F1F5F9]">{label} encountered a data or chart fault</h3>
              <p className="text-xs font-mono text-[#94A3B8]">{this.state.errorMessage}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={this.handleRecover}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Recover Module</span>
          </button>
        </div>
      </section>
    );
  }
}
