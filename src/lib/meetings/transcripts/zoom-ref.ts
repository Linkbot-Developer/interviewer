// Parses what a recruiter pastes to name a Zoom meeting: a join link, a numeric meeting ID or a meeting UUID.

import { fail, zoomUrl } from "./zoom-client";

const MEETING_ID = /^\d{9,13}$/;
const MEETING_UUID = /^[A-Za-z0-9+/_-]{20,24}={0,2}$/;

export type ParsedRef = { numericId: string } | { uuid: string };

const badRef = () => fail("That is not a Zoom meeting link, meeting ID or meeting UUID.", "bad_ref");

/** The meeting ID in the path of a Zoom join link; the passcode is ignored. */
function idFromJoinUrl(text: string): string {
  const id = /^\/j\/(\d+)\/?$/.exec(zoomUrl(text)?.pathname ?? "")?.[1];
  if (!id || !MEETING_ID.test(id)) throw badRef();
  return id;
}

export function parseRef(ref: string): ParsedRef {
  const text = ref.trim();
  if (/^https?:\/\//i.test(text)) return { numericId: idFromJoinUrl(text) };
  if (/^[\d\s-]+$/.test(text)) {
    const digits = text.replace(/[\s-]/g, "");
    if (!MEETING_ID.test(digits)) throw badRef();
    return { numericId: digits };
  }
  if (!MEETING_UUID.test(text)) throw badRef();
  return { uuid: text };
}

/** The `{meetingId}` path segment for a UUID: double encoded when it starts with "/" or contains "//". */
export function encodeUuid(uuid: string): string {
  const encoded = encodeURIComponent(uuid);
  return uuid.startsWith("/") || uuid.includes("//") ? encodeURIComponent(encoded) : encoded;
}
