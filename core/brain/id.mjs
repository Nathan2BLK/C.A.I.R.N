import { randomBytes } from 'node:crypto';

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RANDOM_74 = (1n << 74n) - 1n;
let lastTimestamp = -1n;
let lastSequence = -1n;

export function uuidv7(timestamp = Date.now()) {
  let millis = BigInt(Math.trunc(timestamp));
  if (millis < 0n || millis > 0xffffffffffffn) throw new RangeError('timestamp is outside the UUIDv7 range');

  let sequence = BigInt(`0x${randomBytes(10).toString('hex')}`) & MAX_RANDOM_74;
  if (millis < lastTimestamp || (millis === lastTimestamp && sequence <= lastSequence)) {
    millis = lastTimestamp;
    sequence = lastSequence + 1n;
    if (sequence > MAX_RANDOM_74) {
      millis += 1n;
      sequence = 0n;
    }
  }
  if (millis > 0xffffffffffffn) throw new RangeError('UUIDv7 clock has exhausted the timestamp range');
  lastTimestamp = millis;
  lastSequence = sequence;

  const bytes = Buffer.alloc(16);
  const timestampHex = millis.toString(16).padStart(12, '0');
  for (let index = 0; index < 6; index += 1) {
    bytes[index] = Number.parseInt(timestampHex.slice(index * 2, index * 2 + 2), 16);
  }
  bytes[6] = Number((sequence >> 70n) & 0x0fn) | 0x70;
  bytes[7] = Number(sequence >> 62n) & 0xff;
  let remaining = sequence & ((1n << 62n) - 1n);
  for (let index = 15; index >= 8; index -= 1) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isUuidv7(value) {
  return typeof value === 'string' && UUIDV7.test(value);
}

export function displayId(value) {
  if (!isUuidv7(value)) throw new TypeError('displayId requires a UUIDv7');
  return value.slice(-8);
}
