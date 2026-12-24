# What 4Knights does

What 4Knights can do, what it does only partly, and what is still missing.
Please correct this page when something here is wrong or gets built.

**Yes** means it is there. **Partly** means the everyday use is covered, but there is more to do. **No** means it is not built.

## Databases

| Feature | 4Knights | Notes |
| --- | --- | --- |
| Create, open, rename and label databases | Yes | Renaming renames the folder, and the name travels with the database |
| Import and export PGN | Yes | Also `.zst` and `.gz` |
| Open the database files of other programs | **No** | Export them to PGN first |
| Add the games of one database to another | Yes | Games already there are skipped |
| Edit, save over and delete games | Yes | Deleted games can be brought back |
| Find double games | Yes | *Clean up*: keeps the fullest version, can be undone |
| Correct player names | Yes | *Clean up*: suggests names to merge, or correct one yourself |
| Correct tournament and place names in bulk | Yes | *Browse*: rename one, or tick several to merge them; can be undone |
| Player and tournament lists | Yes | *Browse*: every player, tournament and place with games, years and ratings; no list of annotators or sources |
| Choose the columns of the game list | Yes | Which ones, and their order |
| Tags and stars on games | Yes | Your own tags and one to five stars, for one game or a whole search; they go along when games are exported, merged or backed up. No automatic "beauty" rating |
| Weekly updates with new tournament games | Yes | *Weekly games*: from The Week in Chess, in the installed app |
| Text documents, pictures and video in a database | **No** | |
| Backup into one file | Partly | *Settings → Backup*: repertoire, progress, opponents, settings, and your own games (My games, Lichess, Opponents). Other databases: copy the folder, or export to PGN |
| Millions of games | Yes | Tested with 12.8 million |

## Search

| Feature | 4Knights | Notes |
| --- | --- | --- |
| Players, event, site, year, rating, result, ECO | Yes | |
| Exact position | Yes | |
| Position fragments: any piece, empty squares, mirrored, either colour | Yes | *Advanced search* |
| Material and balance, and how long it lasts | Yes | |
| Pawn structures and typical endings | Yes | Ready-made, or draw your own |
| Sacrifices, underpromotion, smothered mate and other themes | Yes | |
| Manoeuvres (a piece going from one square to another) | **No** | |
| Similar structures and endings to the game on the board | Partly | Same pawns or same material; not ranked by similarity |
| Text in comments, annotated games only | Yes | |
| Saved searches | Yes | |
| Search by annotation symbol, medal, or time control | **No** | |

## Notation and annotation

| Feature | 4Knights | Notes |
| --- | --- | --- |
| Variations, comments, symbols, arrows and coloured squares | Yes | With undo and redo |
| Annotate a game automatically | Yes | *Review → Annotate the game*: symbols, evaluations and better lines |
| Mark the first new move | Yes | Compared with the open database, as part of the automatic annotation |
| Evaluation graph, accuracy and mistakes | Yes | Each mistake is explained in words where the board shows why: a piece left without protection, a fork, a mate allowed or missed |
| Explain the threats, plans and motifs in words | Partly | Reviews say in words what a mistake gave away or missed; plans and quiet threats are not described |
| Diagrams inside the notation, training questions, critical positions | **No** | |
| Read moves aloud, enter moves by voice | **No** | |
| 3D board | Yes | *Board style → 3D*: in a park, a library, on a beach at sunset, a city roof at night or a mountain lake, with wooden, marble or metal pieces. Ray traced while nothing moves, if you like |
| Somebody across the board | Yes | *Board style → 3D → Across the board*, for games against the computer: the Mechanical Turk, Grandpa Kofi, Arjun, Grandma Betty or Daisy sits at the 3D board, thinks, and plays the engine's moves by hand. Also in the endgame and middlegame training |
| Sounds | Yes | Recordings of real pieces on a board for moves, captures, castling and promotion, in three sets, with a volume: *Board style → Sounds* or *Settings*. On the 3D board they come when the piece is set down |

## Engines

| Feature | 4Knights | Notes |
| --- | --- | --- |
| A strong engine included | Yes | Stockfish 19, on phones too |
| Other UCI engines, several lines, hash and threads | Yes | |
| Analysis without a limit, for a time or to a depth | Yes | Several engines side by side share the cores |
| Deep analysis in the background | Yes | One position at a time |
| Engine matches | Yes | |
| Endgame tablebases | Partly | Looked up online; no local files |
| Shared evaluations of a position | Yes | From Lichess |
| Rented cloud engines | **No** | |

## Openings and preparation

| Feature | 4Knights | Notes |
| --- | --- | --- |
| Opening tree and reference games for a position | Yes | |
| Opening books, and making your own | Yes | *Opening books*: 25 openings to learn, from the Najdorf to the London, with the plans of both sides, main lines, how masters did, what Stockfish thinks, and model games. Practise a line in a click |
| Repertoire and training it | Yes | Each line comes back when it is due, after longer and longer times |
| Opening report | Partly | Results, players and games; no suggested plans or critical lines |
| Player record, openings and rating | Yes | |
| Prepare against an opponent: weak spots, where your repertoires meet | Yes | *Prepare → Opponent*, for one side at a time, with your notes |
| Player style and error reports | **No** | |
| Player encyclopedia with photos | **No** | |

## Training

| Feature | 4Knights | Notes |
| --- | --- | --- |
| Tactics | Yes | By theme and at your level. Get a ready-made set from 4Knights' own releases (*Puzzles → Get puzzles*) and it needs no internet; fetching from Lichess, the source, is a choice. Also checkmates from your own games |
| Replay training (guess the move) | Yes | A better move than the one played scores too |
| Endgame training | Yes | 32 endings in five groups, played out against the engine |
| Middlegame training | Yes | 12 typical structures and plans, from master games: play eight moves and see how you did |
| Learn from your mistakes | Yes | Finds the mistakes in your own games and brings each back until you get it right |
| Play against the computer at your level | Yes | |

## Online, sharing and devices

| Feature | 4Knights | Notes |
| --- | --- | --- |
| Lichess: play, download games, broadcasts | Yes | Broadcasts with moves as they are played, running clocks, live and side-to-move signs, and a preview of each board |
| Chess.com games | Yes | *Database → Games from the internet*, in the installed app; Chess.com turns some browsers away |
| Live play | Yes | On Lichess or a 4Knights server |
| Print and PDF | Yes | With diagrams |
| Web pages, e-books and board pictures | **No** | |
| Cloud databases, shared between devices | Yes | With an account and, for now, an invitation; 10 GB for each person: databases, notes, repertoire, progress and settings, encrypted on your device |
| In a browser | Yes | The same app on the website, with an account. Stockfish runs there too, in a smaller build with one thread; the installed apps have the full one |
| Sharing a database with other people | Yes | A link to an encrypted copy; you can send the games again or end it. Others get a copy of their own: nobody edits yours. Up to about 100 MB of games as text. Sharing takes an invitation, opening does not |
| Friends and profiles | Yes | See who is online, watch or challenge them, follow players; everybody's results, ratings and latest games. Needs a free account |
| Sharing a game, a position or a live game | Yes | A link that opens in the app, or in any browser without an account |
| Correspondence chess | Yes | Days for each move, on the 4Knights server, with a free account. Not rated; no e-mail when it is your turn |
| Electronic boards (DGT and others) | **No** | |
| Languages other than English | **No** | |

## Also

- It is free software: no price, no subscription, no account needed, and anyone can read and change the code.
- The ribbon has only the tools for the page you are on, in named groups.
- Closing a board, or the app, with moves or notes that are not saved asks what to do with them.
- You choose what to install: the Masters Chess Database, puzzles and other downloads are asked about at first start, and added or removed under *Settings → Extras*.
- You choose whether things open in new tabs, and how the app feels (*Settings → General*).
- One app for Windows, macOS, Linux, Android and iOS.
- A command-line tool, `sq`, to import, search and export databases from scripts.
- An online play server that a club can run itself.
- Databases in a documented format built on SQLite, so the games are never locked in.

## Next

In the order that would help most people:

1. **Sync between devices**, now that everything of yours fits in one backup file.
2. **Local tablebases**, spoken moves, more languages, and electronic boards.
