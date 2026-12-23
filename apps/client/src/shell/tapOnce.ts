// A double tap sends one message, not two: the second one would only be
// answered with an error, such as that the seek has gone.

/** What is asked for once. A move, a chat line or a sign-in is never held back. */
const ONCE = new Set(['seek', 'cancel_seek', 'accept_seek', 'challenge', 'accept_challenge', 'decline_challenge', 'cancel_challenge', 'offer_draw', 'decline_draw', 'rematch', 'abort', 'resign']);
const WAIT = 1000;

/** Says of each message, given when it is sent, whether it repeats the one just before. */
export function tapOnce(): (msg: { t: string } & Record<string, unknown>, now: number) => boolean {
  let last = '';
  let at = -Infinity;
  return (msg, now) => {
    const text = JSON.stringify(msg);
    const again = ONCE.has(msg.t) && text === last && now - at < WAIT;
    if (!again) {
      last = text;
      at = now;
    }
    return again;
  };
}
