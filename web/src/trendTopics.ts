/// <reference lib="es2022.intl" />
const generic = new Set(
  'with for and the from that this built new best sale piece pieces set adjustable unisex women woman men girl girls boy boys pcs pack two three size sizes'.split(
    ' ',
  ),
);
const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

export function topicTerms(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words = segmenter
    ? Array.from(segmenter.segment(normalized))
        .filter((part) => part.isWordLike)
        .map((part) => part.segment)
    : normalized.match(/[\p{L}\p{N}]+/gu) || [];
  const terms = words
    .map((word) => word.replace(/(?:'s|’s)$/, ''))
    .filter((word) => word.length >= 2 && /\p{L}/u.test(word) && !generic.has(word));
  return Array.from(new Set(terms));
}

export function topicMatches(title: string, terms: string[]): string[] {
  if (!terms.length) return [];
  const actual = new Set(topicTerms(title));
  return terms.filter((term) => actual.has(term));
}
