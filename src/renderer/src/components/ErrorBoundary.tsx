import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import i18next from 'i18next'
import RecoveryScreen from './RecoveryScreen'

interface Props {
  children: ReactNode
  fallback?: ReactNode
  onReturn?: () => void
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.error) {
      if (this.props.fallback) return this.props.fallback
      if (this.props.onReturn)
        return (
          <RecoveryScreen
            code="startup"
            onRetry={() => this.setState({ error: null })}
            onReturn={() => {
              this.props.onReturn?.()
              this.setState({ error: null })
            }}
          />
        )
      return (
        <div className="flex h-screen w-full flex-col items-center justify-center gap-4 bg-background p-8 text-foreground">
          <h1 className="text-2xl font-bold text-danger">
            {i18next.t('error.somethingWentWrong')}
          </h1>
          <button
            className="rounded bg-primary px-4 py-2 text-white"
            onClick={() => this.setState({ error: null })}
          >
            {i18next.t('error.tryAgain')}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
