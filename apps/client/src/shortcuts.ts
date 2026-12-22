// Keyboard shortcuts: the actions that have one, their default keys, and
// the keys the user chose instead (kept on this device). A key is written
// as modifiers then the key: "Mod+Shift+C". "Mod" is Cmd on a Mac and Ctrl
// elsewhere.

import { storageGet, storageSet } from './chess';

export interface ActionDef {
  id: string;
  label: string;
  group: string;
  /** The keys it has until the user changes them (an action can have several). */
  keys: string[];
}

export const ACTIONS: ActionDef[] = [
  // The board
  { id: 'board.prev', label: 'Previous move', group: 'Board', keys: ['ArrowLeft'] },
  { id: 'board.next', label: 'Next move', group: 'Board', keys: ['ArrowRight'] },
  { id: 'board.first', label: 'Start of the game', group: 'Board', keys: ['ArrowUp', 'Home'] },
  { id: 'board.last', label: 'End of the game', group: 'Board', keys: ['ArrowDown', 'End'] },
  { id: 'board.flip', label: 'Flip the board', group: 'Board', keys: ['F'] },
  { id: 'board.new', label: 'New board', group: 'Board', keys: ['Mod+N'] },
  { id: 'board.style', label: 'Board and piece style', group: 'Board', keys: ['Mod+Shift+B'] },
  // Notation
  { id: 'notation.annotate', label: 'Annotation mode on or off', group: 'Notation', keys: ['Mod+Shift+A'] },
  { id: 'notation.draw', label: 'Drawing mode', group: 'Notation', keys: ['D'] },
  { id: 'notation.view', label: 'Switch between notation and scoresheet', group: 'Notation', keys: ['V'] },
  { id: 'notation.delete', label: 'Delete from here', group: 'Notation', keys: ['Delete', 'Backspace'] },
  { id: 'notation.undo', label: 'Undo the last change to the moves or notes', group: 'Notation', keys: ['Mod+Z'] },
  { id: 'notation.redo', label: 'Redo', group: 'Notation', keys: ['Mod+Shift+Z'] },
  { id: 'notation.promote', label: 'Make this variation the main line', group: 'Notation', keys: ['Mod+ArrowUp'] },
  { id: 'sym.!', label: 'Symbol !  (good move)', group: 'Notation', keys: ['1'] },
  { id: 'sym.?', label: 'Symbol ?  (mistake)', group: 'Notation', keys: ['2'] },
  { id: 'sym.!!', label: 'Symbol !!  (brilliant move)', group: 'Notation', keys: ['3'] },
  { id: 'sym.??', label: 'Symbol ??  (blunder)', group: 'Notation', keys: ['4'] },
  { id: 'sym.!?', label: 'Symbol !?  (interesting move)', group: 'Notation', keys: ['5'] },
  { id: 'sym.?!', label: 'Symbol ?!  (dubious move)', group: 'Notation', keys: ['6'] },
  { id: 'sym.=', label: 'Symbol =  (equal)', group: 'Notation', keys: ['7'] },
  { id: 'sym.clear', label: 'Take the symbol away', group: 'Notation', keys: ['0'] },
  // Panes and engine
  { id: 'pane.notation', label: 'Notation pane', group: 'Panes and engine', keys: ['Alt+Shift+N'] },
  { id: 'pane.engine', label: 'Engine pane', group: 'Panes and engine', keys: ['Alt+Shift+E'] },
  { id: 'pane.book', label: 'Book pane', group: 'Panes and engine', keys: ['Alt+Shift+B'] },
  { id: 'pane.database', label: 'Database pane', group: 'Panes and engine', keys: ['Alt+Shift+D'] },
  { id: 'engine.toggle', label: 'Engine on or off', group: 'Panes and engine', keys: ['Mod+E'] },
  // Games and databases
  { id: 'position.copy', label: 'Copy the position (FEN)', group: 'Games and databases', keys: ['Mod+Shift+C'] },
  { id: 'game.copy', label: 'Copy the game (PGN)', group: 'Games and databases', keys: ['Mod+Alt+C'] },
  { id: 'game.save', label: 'Save the game as PGN', group: 'Games and databases', keys: ['Mod+S'] },
  { id: 'game.saveToDatabase', label: 'Save the game to its database (or add it to one)', group: 'Games and databases', keys: ['Mod+Shift+S'] },
  { id: 'db.open', label: 'Open a database', group: 'Games and databases', keys: ['Mod+O'] },
  { id: 'db.new', label: 'New database', group: 'Games and databases', keys: ['Mod+Shift+N'] },
  { id: 'db.search', label: 'Search the database for this position', group: 'Games and databases', keys: ['Mod+F'] },
  { id: 'game.prev', label: 'Previous game of the list', group: 'Games and databases', keys: ['Mod+Alt+ArrowLeft'] },
  { id: 'game.next', label: 'Next game of the list', group: 'Games and databases', keys: ['Mod+Alt+ArrowRight'] },
  { id: 'tab.close', label: 'Close the tab', group: 'Go to', keys: ['Mod+Alt+W'] },
  { id: 'game.review', label: 'Review the game', group: 'Games and databases', keys: ['Alt+R'] },
  // Moving around
  { id: 'nav.back', label: 'Back to where you were', group: 'Go to', keys: ['Mod+['] },
  { id: 'nav.home', label: 'Home', group: 'Go to', keys: ['Alt+0'] },
  { id: 'nav.play', label: 'Play', group: 'Go to', keys: ['Alt+1'] },
  { id: 'nav.analyse', label: 'Analyse', group: 'Go to', keys: ['Alt+2'] },
  { id: 'nav.prepare', label: 'Prepare', group: 'Go to', keys: ['Alt+3'] },
  { id: 'nav.database', label: 'Database', group: 'Go to', keys: ['Alt+4'] },
  { id: 'nav.settings', label: 'Settings', group: 'Go to', keys: ['Mod+Comma'] },
  { id: 'help.shortcuts', label: 'Show the keyboard shortcuts', group: 'Go to', keys: ['Shift+?'] },
];

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const STORE = 'sq.shortcuts';
type Overrides = Record<string, string[]>;

const overrides = (): Overrides => {
  const raw = storageGet<Overrides>(STORE, {});
  const out: Overrides = {};
  for (const [id, keys] of Object.entries(raw)) {
    if (Array.isArray(keys) && keys.every((k) => typeof k === 'string') && ACTIONS.some((a) => a.id === id)) out[id] = keys;
  }
  return out;
};

/** The keys of every action: the user's choice where there is one. */
export function bindings(): Record<string, string[]> {
  const mine = overrides();
  return Object.fromEntries(ACTIONS.map((a) => [a.id, mine[a.id] ?? a.keys]));
}

function announce() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('sq-shortcuts'));
}

export function setKeys(id: string, keys: string[]): void {
  const mine = overrides();
  const def = ACTIONS.find((a) => a.id === id);
  if (!def) return;
  if (keys.join('|') === def.keys.join('|')) delete mine[id];
  else mine[id] = keys;
  storageSet(STORE, mine);
  announce();
}

export function resetKeys(id?: string): void {
  if (id === undefined) storageSet(STORE, {});
  else {
    const mine = overrides();
    delete mine[id];
    storageSet(STORE, mine);
  }
  announce();
}

/** Which action has `combo`, other than `except`. */
export function owner(combo: string, except?: string, all = bindings()): string | undefined {
  return Object.keys(all).find((id) => id !== except && all[id].includes(combo));
}

const NAMED: Record<string, string> = { ' ': 'Space', Esc: 'Escape' };

/** The combo for a key press, or null for a press of a modifier alone. */
export function comboFromEvent(e: KeyboardEvent, mac = isMac): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key)) return null;
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else key = NAMED[e.key] ?? e.key;
  if (key.length === 1) key = key.toUpperCase();
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push('Mod');
  if (mac ? e.ctrlKey : e.metaKey) mods.push(mac ? 'Ctrl' : 'Meta');
  if (e.altKey) mods.push('Alt');
  // Shift makes "?" out of "/": the character already says it.
  const shifted = e.shiftKey && !(key.length === 1 && !/[A-Z0-9]/.test(key));
  if (shifted) mods.push('Shift');
  return [...mods, key].join('+');
}

const SPOKEN: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Backspace: '⌫',
  Delete: 'Del',
  Comma: ',',
  Escape: 'Esc',
};

/** A combo as people write it: "⌘⇧C" on a Mac, "Ctrl+Shift+C" elsewhere. */
export function showCombo(combo: string, mac = isMac): string {
  const parts = combo.split('+');
  const key = parts.pop() ?? '';
  const k = SPOKEN[key] ?? key;
  if (mac) {
    const sign: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Meta: '⌘' };
    return parts.map((p) => sign[p] ?? p).join('') + k;
  }
  return [...parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)), k].join('+');
}
