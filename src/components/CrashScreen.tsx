import { Component, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button, Empty } from './ui'

/** Without this, one screen that throws while drawing leaves a blank page. */
export class CrashScreen extends Component<{ children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false }

  static getDerivedStateFromError() {
    return { crashed: true }
  }

  componentDidCatch(error: unknown) {
    // React keeps a caught error to itself. This hands it to lib/report.ts.
    globalThis.reportError?.(error)
  }

  render() {
    if (!this.state.crashed) return this.props.children
    return (
      <div className="grid min-h-dvh place-items-center">
        <Empty
          icon={<TriangleAlert className="size-6" />}
          title="This screen stopped working"
          action={<Button onClick={() => window.location.assign('/')}>Open SplittyWise again</Button>}
        >
          Nothing you saved is lost. The problem has been reported.
        </Empty>
      </div>
    )
  }
}
