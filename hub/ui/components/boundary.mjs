// Error boundary: a view that throws while drawing shows a calm error state (components/states.mjs
// CrashState) in its own place, and the rail, the top bar, the palette and every other view keep working.
// `resetKey` (the route, a resource's data) clears the error when it changes; Retry clears it and refetches.
import { html, Component } from '../vendor/preact-htm.mjs';
import { CrashState } from './states.mjs';
import { invalidate } from '../lib/hooks.mjs';

export class Boundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.retry = () => {
      this.setState({ error: null });
      if (this.props.refetch !== false) invalidate('/api/');
    };
  }

  componentDidCatch(error) {
    // Kept in the console for whoever debugs it; the person sees CrashState.
    if (typeof console !== 'undefined') console.error(`Cairn: ${this.props.what || 'a view'} failed to draw`, error);
    this.setState({ error: error instanceof Error ? error : new Error(String(error)) });
  }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render({ children, what = 'this view', compact = false, fallback }, { error }) {
    if (!error) return children;
    if (fallback !== undefined) return typeof fallback === 'function' ? fallback(error, this.retry) : fallback;
    return html`<${CrashState} error=${error} what=${what} compact=${compact} onRetry=${this.retry} />`;
  }
}
