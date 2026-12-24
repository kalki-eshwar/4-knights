// The recovery code, shown once: right after it was made.

import { useState } from 'react';
import { isMobile, saveText } from '../api';
import { codeNoted, useAccount } from '../shell/cloud/account';
import { Modal } from './Modal';

export function RecoveryCode() {
  const { code, session } = useAccount();
  const [noted, setNoted] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  if (!code || !session) return null;

  const done = () => {
    if (!noted) {
      setSaid('Tick the box below once you have kept it.');
      return;
    }
    codeNoted();
    setNoted(false);
    setSaid(null);
  };
  const file = `4Knights recovery code\n\nAccount: ${session.name}\nCode: ${code}\n\nWith this code you can set a new password. Keep it somewhere safe: whoever has it can open the account.\n`;

  return (
    <Modal
      title="Your recovery code"
      className="recovery-code"
      onClose={done}
      footer={
        <button className="button primary" disabled={!noted} onClick={done}>
          Done
        </button>
      }
    >
      <p>
        If you forget your password, this code is the only way back into your account and to what it keeps in the cloud. We do not have it and cannot make another one for
        you. Write it down, or keep it in a password manager.
      </p>
      <p className="recovery-code-text" data-testid="recovery-code">
        {code}
      </p>
      <div className="panel-actions">
        <button
          className="button"
          onClick={() =>
            navigator.clipboard.writeText(code).then(
              () => setSaid('Copied.'),
              () => setSaid('It could not be copied. Write it down instead.'),
            )
          }
        >
          Copy
        </button>
        {!isMobile && (
          <button
            className="button"
            onClick={() =>
              saveText('4Knights recovery code.txt', file).then(
                () => setSaid(null),
                (e: Error) => setSaid(e.message),
              )
            }
          >
            Save as a file
          </button>
        )}
        {said && (
          <span className="muted small" role="status">
            {said}
          </span>
        )}
      </div>
      <label className="check recovery-code-check">
        <input type="checkbox" checked={noted} onChange={(e) => setNoted(e.target.checked)} />
        <span>I have kept it somewhere safe</span>
      </label>
    </Modal>
  );
}
