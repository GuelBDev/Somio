import { uniqueTracks, type Track } from './types';

export type TasteProfile = {
  completed: boolean;
  genres: string[];
  artists: string[];
  songs: string[];
  updatedAt: number;
};

/** Cleans the first-run quiz answers to bounded, non-empty preference lists. */
export function makeTasteProfile(input: { genres: string[]; artists: string[]; songs: string[] }, updatedAt = Date.now()): TasteProfile {
  const clean = (items: string[], limit: number) => [...new Set(items.map(value => value.trim().slice(0, 80)).filter(Boolean))].slice(0, limit);
  const genres = clean(input.genres, 5);
  const artists = clean(input.artists, 5);
  const songs = clean(input.songs, 5);
  return { completed: genres.length > 0 || artists.length > 0 || songs.length > 0, genres, artists, songs, updatedAt };
}

/** Creates a small set of catalogue searches from the listener's chosen genres, artists, and songs. */
export function tasteSearchTerms(profile: TasteProfile, anchor?: Track) {
  const terms: { query: string; genre?: string; artist?: string; song?: string }[] = [];
  if (anchor?.artist) terms.push({ query: `${anchor.artist} similar songs`, artist: anchor.artist });
  for (const genre of profile.genres.slice(0, 2)) terms.push({ query: `${genre} music`, genre });
  for (const artist of profile.artists.slice(0, 2)) terms.push({ query: `${artist} popular songs`, artist });
  for (const song of profile.songs.slice(0, 2)) terms.push({ query: `${song} similar songs`, song });
  const seen = new Set<string>();
  return terms.filter(term => {
    const key = term.query.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 4);
}

function normalized(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
}

/** Scores a candidate against the user's quiz and the currently playing track. */
export function scoreTasteTrack(track: Track, profile: TasteProfile, anchor?: Track) {
  const artist = normalized(track.artist);
  const title = normalized(track.title);
  let score = 0;
  for (const preference of profile.artists) if (artist.includes(normalized(preference))) score += 9;
  for (const preference of profile.songs) if (title.includes(normalized(preference)) || normalized(preference).includes(title)) score += 7;
  for (const tag of track.tasteTags || []) if (profile.genres.some(genre => normalized(genre) === normalized(tag))) score += 6;
  if (anchor && normalized(track.artist) === normalized(anchor.artist)) score += 5;
  return score;
}

/** Sorts a home feed with matching tastes first while preserving provider order for equal scores. */
export function rankForTaste(tracks: Track[], profile: TasteProfile, anchor?: Track) {
  return uniqueTracks(tracks).map((track, index) => ({ track, index, score: scoreTasteTrack(track, profile, anchor) }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(item => item.track);
}

/** Builds a no-repeat radio queue, choosing among the best-matching tracks with bounded variety. */
export function radioQueue(tracks: Track[], anchor: Track, profile: TasteProfile, random = Math.random, limit = 24) {
  const remaining = uniqueTracks(tracks).filter(track => track.id !== anchor.id);
  const result: Track[] = [];
  while (remaining.length && result.length < limit) {
    remaining.sort((a, b) => scoreTasteTrack(b, profile, anchor) - scoreTasteTrack(a, profile, anchor));
    const groupSize = Math.min(5, remaining.length);
    const index = Math.min(groupSize - 1, Math.floor(Math.max(0, Math.min(0.999999, random())) * groupSize));
    result.push(remaining.splice(index, 1)[0]);
  }
  return result;
}
