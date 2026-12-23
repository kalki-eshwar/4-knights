// Coming back from lichess.org after allowing 4Knights there. The app hears
// the answer on a port of the computer; the website is opened with it in a
// new tab, which hands it to the one that asked and closes.

const CHANNEL = 'sq-lichess';
type Answer = { code?: string; state: string; error?: string };

export const comeBackTo = (): string => `${location.origin}/`;

/** Whether this tab was opened by lichess.org with an answer. */
export function takeLichessAnswer(): boolean {
  const q = new URLSearchParams(location.search);
  const state = q.get('state');
  const [code, error] = [q.get('code'), q.get('error')];
  if (!state || (!code && !error)) return false;
  history.replaceState(null, '', '/');
  const c = new BroadcastChannel(CHANNEL);
  c.postMessage({ state, code: code ?? undefined, error: error ?? undefined } satisfies Answer);
  c.close();
  document.getElementById('root')!.textContent = 'You can close this tab and go back to 4Knights.';
  window.close();
  return true;
}

/** Waits for the answer to the request with this `state`. */
export function lichessAnswer(state: string, ms: number): { code: Promise<string>; cancel: () => void } {
  const c = new BroadcastChannel(CHANNEL);
  let cancel = () => {};
  const code = new Promise<string>((resolve, reject) => {
    cancel = () => reject(new Error('The sign-in was cancelled.'));
    const timer = window.setTimeout(() => reject(new Error('Nothing came back from Lichess. Try again.')), ms);
    c.onmessage = (e: MessageEvent<Answer>) => {
      if (e.data.state !== state) return;
      window.clearTimeout(timer);
      if (e.data.code) resolve(e.data.code);
      else reject(new Error(e.data.error === 'access_denied' ? 'You did not allow 4Knights on Lichess.' : `Lichess refused: ${e.data.error}`));
    };
  }).finally(() => c.close());
  return { code, cancel };
}
