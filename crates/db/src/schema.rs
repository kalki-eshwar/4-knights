//! SQLite schema. Bump `FORMAT_VERSION` on incompatible changes.
//! Connection pragmas (WAL, cache size) are set in `Database::open`.

pub(crate) const FORMAT_VERSION: &str = "1";

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS sites (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    white INTEGER NOT NULL REFERENCES players(id),
    black INTEGER NOT NULL REFERENCES players(id),
    event INTEGER NOT NULL REFERENCES events(id),
    site INTEGER NOT NULL REFERENCES sites(id),
    date INTEGER NOT NULL,          -- yyyymmdd, unknown parts are 0
    round TEXT,
    result INTEGER NOT NULL,        -- 0 unknown, 1 white, 2 black, 3 draw
    white_elo INTEGER,
    black_elo INTEGER,
    eco TEXT,
    ply_count INTEGER NOT NULL,
    start_fen TEXT,                 -- NULL for the standard start
    moves BLOB NOT NULL,            -- one byte per ply, see encode.rs
    extra_tags TEXT,                -- other tags as 'Name<TAB>Value' lines
    flags INTEGER NOT NULL,
    dedup_key INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS annotations (
    game_id INTEGER PRIMARY KEY REFERENCES games(id),
    pgn TEXT NOT NULL
);
-- What the user marks games with (see marks.rs). Added later, too.
CREATE TABLE IF NOT EXISTS labels (
    game_id INTEGER NOT NULL,
    label TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (game_id, label)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS labels_label ON labels(label);
CREATE TABLE IF NOT EXISTS stars (game_id INTEGER PRIMARY KEY, stars INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS games_white ON games(white);
CREATE INDEX IF NOT EXISTS games_black ON games(black);
CREATE INDEX IF NOT EXISTS games_event ON games(event);
-- Added later: an older database gets it (built once) when next opened.
CREATE INDEX IF NOT EXISTS games_site ON games(site);
CREATE INDEX IF NOT EXISTS games_date ON games(date);
CREATE INDEX IF NOT EXISTS games_dedup ON games(dedup_key);
";
