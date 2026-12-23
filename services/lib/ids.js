import { randomBytes } from 'node:crypto';

// Base32 de Crockford: sem I, L, O e U, para ninguém confundir 0 com O ao digitar um código.
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Identificador aleatório, curto e sem caracteres ambíguos (5 bits por caractere). */
export function newId(length = 12) {
  const bytes = randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i++) id += ALPHABET[bytes[i] & 31];
  return id;
}

/** Codifica bytes em base32 de Crockford. */
export function base32(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
