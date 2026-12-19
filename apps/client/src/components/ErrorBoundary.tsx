// Keeps one screen's failure on that screen: the rest of the app (and a
// game in progress on another screen) carries on, and this screen offers
// to start again.

import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  name: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  attempt: number;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    // Anything can be thrown. A thrown null or undefined would otherwise
    // look like "no error" and render the failing screen again, over and
    // over; a thrown string has no message to show.
    if (error instanceof Error) return { error };
    const text = typeof error === 'string' ? error : error === null || error === undefined ? '' : String(error);
    return { error: new Error(text || 'An unknown error.') };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`${this.props.name} failed`, error, info.componentStack);
  }

  render() {
    const { error, attempt } = this.state;
    if (error) {
      return (
        <div className="page narrow">
          <h1>{this.props.name}</h1>
          <p className="lead">Something went wrong on this screen.</p>
          <p className="banner error">{error.message || 'An unknown error.'}</p>
          <button className="button primary" onClick={() => this.setState({ error: null, attempt: attempt + 1 })}>
            Start this screen again
          </button>
        </div>
      );
    }
    // A new key remounts the screen with fresh state after a retry.
    return <div key={attempt} style={{ display: 'contents' }}>{this.props.children}</div>;
  }
}
