const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 unambiguous chars (no O, 0, I, 1)

/** Generates a CSPRNG trace ID formatted as PF-XXXX-XXXX. */
export function generateTraceId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += ALPHABET.charAt(bytes[i] & 31);
    part2 += ALPHABET.charAt(bytes[i + 4] & 31);
  }
  return `PF-${part1}-${part2}`;
}
