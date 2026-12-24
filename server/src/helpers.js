export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function notify(q, userIds, complaintId, message) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length) {
    await q.query(`INSERT INTO notifications (user_id, complaint_id, message) SELECT unnest($1::int[]), $2, $3`,
      [ids, complaintId, message]);
  }
}

export const adminIds = async (q) =>
  (await q.query(`SELECT id FROM users WHERE role = 'admin' AND active`)).rows.map((r) => r.id);

export function text(value, label, min, max) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length < min || s.length > max) throw new HttpError(400, `${label} must be ${min} to ${max} characters`);
  return s;
}

export function whole(value, label, min = 1, max = 2147483647) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label} is not valid`);
  return n;
}

// Checks the real file type from its first bytes, not from its name.
export function readPhoto(base64) {
  if (!base64) return null;
  if (typeof base64 !== 'string') throw new HttpError(400, 'Photo is not valid');
  const data = Buffer.from(base64, 'base64');
  if (data.length > 2 * 1024 * 1024) throw new HttpError(400, 'Photo must be smaller than 2 MB');
  let mime;
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) mime = 'image/jpeg';
  else if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mime = 'image/png';
  else if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') mime = 'image/webp';
  else throw new HttpError(400, 'Photo must be a JPG, PNG or WebP image');
  return { data, mime };
}
