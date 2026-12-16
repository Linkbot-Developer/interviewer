// Pure: reading the HLS playlist ffmpeg writes for one piece, and writing the one playlist the recruiter's player loads.
// Each piece is a single fMP4 file (`-hls_flags single_file`): its init section and fragments are byte ranges of it.
// Pieces are joined with EXT-X-DISCONTINUITY and their own EXT-X-MAP, so pieces recorded by different browsers (and so
// with different encoder settings) play back to back. Checked in Chrome, Firefox and WebKit in the recording spike.

import type { PiecePlaylist } from "@/lib/db/schema";

const BYTERANGE = /^\d+@\d+$/;

/** The parts of a piece's playlist that are needed again; the file name is not kept (the route serves the file). */
export function parsePiecePlaylist(m3u8: string): PiecePlaylist {
  const lines = m3u8.split(/\r?\n/).map((l) => l.trim());
  let map: string | null = null;
  const fragments: PiecePlaylist["fragments"] = [];
  let duration: number | null = null;
  let range: string | null = null;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-MAP:")) {
      const m = /BYTERANGE="(\d+@\d+)"/.exec(line);
      if (!m) throw new Error("piece playlist: the init section has no byte range (was single_file used?)");
      map = m[1]!;
    } else if (line.startsWith("#EXTINF:")) {
      duration = parseFloat(line.slice("#EXTINF:".length));
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      range = line.slice("#EXT-X-BYTERANGE:".length);
    } else if (line && !line.startsWith("#") && duration != null) {
      if (!range || !BYTERANGE.test(range) || !Number.isFinite(duration)) throw new Error("piece playlist: a fragment has no byte range");
      fragments.push({ duration, range });
      duration = null;
      range = null;
    }
  }
  if (!map) throw new Error("piece playlist: no init section");
  if (fragments.length === 0) throw new Error("piece playlist: no fragments");
  return { map, fragments };
}

export const playlistDurationMs = (p: PiecePlaylist) => Math.round(p.fragments.reduce((s, f) => s + f.duration, 0) * 1000);

/** One VOD playlist for the whole recording. `uri` gives the URL the player fetches a piece's file from. */
export function buildPlaylist(pieces: { id: string; playlist: PiecePlaylist }[], uri: (id: string) => string): string {
  const longest = Math.max(1, ...pieces.flatMap((p) => p.playlist.fragments.map((f) => f.duration)));
  const out = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD", `#EXT-X-TARGETDURATION:${Math.ceil(longest)}`, "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-INDEPENDENT-SEGMENTS"];
  pieces.forEach((piece, i) => {
    if (!BYTERANGE.test(piece.playlist.map)) throw new Error("bad init range");
    const url = uri(piece.id);
    if (i > 0) out.push("#EXT-X-DISCONTINUITY");
    out.push(`#EXT-X-MAP:URI="${url}",BYTERANGE="${piece.playlist.map}"`);
    for (const f of piece.playlist.fragments) {
      if (!BYTERANGE.test(f.range)) throw new Error("bad fragment range");
      out.push(`#EXTINF:${f.duration.toFixed(6)},`, `#EXT-X-BYTERANGE:${f.range}`, url);
    }
  });
  out.push("#EXT-X-ENDLIST", "");
  return out.join("\n");
}

/** WebVTT captions on the playlist's timeline, one cue per turn, from that turn's start to the next one's. */
export function buildCaptions(turns: { start: number | null; speaker: string; text: string }[], totalS: number): string {
  const stamp = (s: number) => {
    const ms = Math.max(0, Math.round(s * 1000));
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    const sec = Math.floor((ms % 60_000) / 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
  };
  // A cue's text must not contain "-->" or a blank line; "<" and "&" would be read as markup.
  const clean = (s: string) => s.replace(/-->/g, "→").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\s*\n\s*/g, " ").trim();
  const timed = turns.filter((t): t is { start: number; speaker: string; text: string } => t.start != null);
  const out = ["WEBVTT", ""];
  timed.forEach((t, i) => {
    const end = Math.min(totalS, i + 1 < timed.length ? timed[i + 1]!.start : totalS);
    if (end <= t.start) return;
    out.push(`${stamp(t.start)} --> ${stamp(end)}`, `${clean(t.speaker)}: ${clean(t.text)}`, "");
  });
  return out.join("\n");
}
