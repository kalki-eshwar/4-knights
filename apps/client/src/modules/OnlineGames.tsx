// Bring your own games in from Lichess or Chess.com.

import type { Shell } from '../App';
import { GetGames } from '../components/GetGames';

export function OnlineGames({ shell }: { shell: Shell }) {
  const mine = shell.known.find((d) => d.kind === 'mine');
  return (
    <div className="page narrow">
      <h1>Games from the internet</h1>
      <p className="lead">Bring in the games you played on Lichess or Chess.com. Run it again whenever you like: games you already have are skipped.</p>
      <GetGames shell={shell} to="mine" button="Get my games" onDone={(_, db) => shell.openDatabaseTab(db.path)} />
      {mine && (
        <p>
          <button className="button" onClick={() => shell.openDatabaseTab(mine.path)}>
            Open My games ({mine.games.toLocaleString()})
          </button>
        </p>
      )}
      <p className="muted small">Only public games can be fetched, and only the user name is sent. If you sign in on the Lichess screen, your Lichess games are also kept up to date by themselves.</p>
    </div>
  );
}
