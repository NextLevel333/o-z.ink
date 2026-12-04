export const MAX_AUTOPLAY = 2;
/** A video may start once this much of it is visible, and keeps playing until it is almost gone. */
export const START_RATIO = 0.6;
export const KEEP_RATIO = 0.15;

export interface Candidate<T> {
  item: T;
  ratio: number;
  playing: boolean;
  order: number;
}

/** Which videos should be playing now: at most `max`, most visible first; playing ones get a small head start. */
export function selectPlaying<T>(candidates: Candidate<T>[], max = MAX_AUTOPLAY): Set<T> {
  return new Set(
    candidates
      .filter((c) => c.ratio >= START_RATIO || (c.playing && c.ratio >= KEEP_RATIO))
      .sort((a, b) => b.ratio + (b.playing ? 0.1 : 0) - (a.ratio + (a.playing ? 0.1 : 0)) || a.order - b.order)
      .slice(0, max)
      .map((c) => c.item),
  );
}
