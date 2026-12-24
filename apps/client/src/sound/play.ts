// Plays the sounds of the board, as loud as the person likes.

import club from '../assets/sounds/club.wav';
import soft from '../assets/sounds/soft.wav';
import wood from '../assets/sounds/wood.wav';
import { getPrefs } from '../shell/prefs';
import { CLIPS, hitsOf, inTurn, knocker, readWav, type SoundName, type SoundSet } from './knocks';

const FILES: Record<SoundSet, string> = { wood, club, soft };
/** Sound equipment left running keeps a computer awake; it rests after this. */
const REST = 20_000;
/** A sound that could not be heard in time is not made up for later. */
const LATE = 400;

let context: AudioContext | null = null;
let rest: ReturnType<typeof setTimeout> | undefined;
let last = -Infinity;
const knock = knocker();
const files = new Map<SoundSet, Promise<ReturnType<typeof readWav>>>();
const buffers = new Map<SoundSet, AudioBuffer>();

function ears(): AudioContext | null {
  if (context) return context;
  if (typeof AudioContext === 'undefined') return null;
  try {
    // On an iPhone: along with the music that is playing, and silent with the switch.
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'ambient';
    context = new AudioContext({ latencyHint: 'interactive' });
  } catch {
    return null;
  }
  return context;
}

function fileOf(set: SoundSet) {
  let f = files.get(set);
  if (!f) {
    f = fetch(FILES[set])
      .then((r) => r.arrayBuffer())
      .then(readWav);
    // Another try next time.
    f.catch(() => files.delete(set));
    files.set(set, f);
  }
  return f;
}

/** Fetches the chosen sounds, so that the first move is heard on time. */
export function readySounds(): void {
  const { sound } = getPrefs();
  if (sound !== 'off') void fileOf(sound).catch(() => undefined);
}

/** A piece is being picked up: waking the sound takes a moment, which would be missing when it lands. */
export function wakeSounds(): void {
  const { sound, volume } = getPrefs();
  const c = sound !== 'off' && volume > 0 ? ears() : null;
  if (!c || c.state === 'running') return;
  restLater(c);
  void c.resume().catch(() => undefined);
}

function restLater(c: AudioContext) {
  clearTimeout(rest);
  rest = setTimeout(() => void c.suspend().catch(() => undefined), REST);
}

async function bufferOf(c: AudioContext, set: SoundSet): Promise<AudioBuffer> {
  let b = buffers.get(set);
  if (!b) {
    const { rate, samples } = await fileOf(set);
    b = c.createBuffer(1, samples.length, rate);
    b.getChannelData(0).set(samples);
    buffers.set(set, b);
  }
  return b;
}

/** Plays one sound; `set` to try another than the chosen one. */
export async function playSound(name: SoundName, set?: SoundSet): Promise<void> {
  const { sound, volume } = getPrefs();
  const chosen = set ?? (sound === 'off' ? null : sound);
  const c = chosen && volume > 0 ? ears() : null;
  if (!chosen || !c) return;
  restLater(c);
  const asked = performance.now();
  try {
    // Until the person has touched the page, browsers keep it silent.
    if (c.state !== 'running') await c.resume();
    const buffer = buffers.get(chosen) ?? (await bufferOf(c, chosen));
    const now = inTurn(c.currentTime, last);
    if (performance.now() - asked > LATE || now === null) return;
    last = now;
    const all = c.createGain();
    // Loudness is felt in steps, not in a straight line.
    all.gain.value = (volume / 100) ** 1.6;
    all.connect(c.destination);
    const slot = buffer.duration / CLIPS;
    for (const h of hitsOf(name, knock)) {
      const source = c.createBufferSource();
      source.buffer = buffer;
      const gain = c.createGain();
      gain.gain.value = h.loud;
      source.connect(gain).connect(all);
      source.start(now + h.at, h.clip * slot, slot);
    }
  } catch {
    // No sound is no reason to stop anything.
  }
}
