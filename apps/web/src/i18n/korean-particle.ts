// null: the name does not end in Hangul, so the particle is written with
// both forms, as the console writes 을(를).
function endsInConsonant(name: string): boolean | null {
  const code = [...name].at(-1)?.codePointAt(0) ?? 0;
  if (code < 0xac00 || code > 0xd7a3) return null;
  return (code - 0xac00) % 28 !== 0;
}

// 이 after a final consonant, 가 after a vowel.
export function subjectParticle(name: string): string {
  const consonant = endsInConsonant(name);
  return consonant === null ? "이(가)" : consonant ? "이" : "가";
}

// 을 after a final consonant, 를 after a vowel.
export function objectParticle(name: string): string {
  const consonant = endsInConsonant(name);
  return consonant === null ? "을(를)" : consonant ? "을" : "를";
}
