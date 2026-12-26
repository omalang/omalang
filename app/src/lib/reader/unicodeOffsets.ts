export interface TextSpan {
  start: number;
  end: number;
}

const LONG_TEXT_THRESHOLD = 256;
const MAX_CACHED_TEXTS = 32;
const scalarBoundaryCache = new Map<string, number[]>();

function buildBoundaries(text: string): number[] {
  const boundaries = [0];
  let utf16 = 0;
  for (const scalar of text) {
    utf16 += scalar.length;
    boundaries.push(utf16);
  }
  return boundaries;
}

function getBoundaries(text: string): number[] {
  if (text.length < LONG_TEXT_THRESHOLD) return buildBoundaries(text);
  const cached = scalarBoundaryCache.get(text);
  if (cached) return cached;
  const boundaries = buildBoundaries(text);
  if (scalarBoundaryCache.size >= MAX_CACHED_TEXTS) {
    const oldest = scalarBoundaryCache.keys().next().value;
    if (oldest !== undefined) scalarBoundaryCache.delete(oldest);
  }
  scalarBoundaryCache.set(text, boundaries);
  return boundaries;
}

function assertIntegerOffset(offset: number, label: string): void {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`Invalid ${label}: expected a non-negative integer`);
  }
}

function assertSpan(span: TextSpan, label: string): void {
  assertIntegerOffset(span.start, `${label} start`);
  assertIntegerOffset(span.end, `${label} end`);
  if (span.end < span.start) throw new Error(`Invalid ${label}: end precedes start`);
}

export function scalarToUtf16(text: string, scalarOffset: number): number {
  assertIntegerOffset(scalarOffset, "scalar offset");
  const boundaries = getBoundaries(text);
  if (scalarOffset >= boundaries.length) throw new Error("Invalid scalar offset: outside text");
  return boundaries[scalarOffset];
}

export function utf16ToScalar(text: string, utf16Offset: number): number {
  assertIntegerOffset(utf16Offset, "UTF-16 offset");
  if (utf16Offset > text.length) throw new Error("Invalid UTF-16 offset: outside text");
  const boundaries = getBoundaries(text);
  let low = 0;
  let high = boundaries.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle] === utf16Offset) return middle;
    if (boundaries[middle] < utf16Offset) low = middle + 1;
    else high = middle - 1;
  }
  throw new Error("Invalid UTF-16 offset: splits a surrogate pair");
}

export function scalarSpanToUtf16(text: string, span: TextSpan): TextSpan {
  assertSpan(span, "scalar span");
  return { start: scalarToUtf16(text, span.start), end: scalarToUtf16(text, span.end) };
}

export function utf16SpanToScalar(text: string, span: TextSpan): TextSpan {
  assertSpan(span, "UTF-16 span");
  return { start: utf16ToScalar(text, span.start), end: utf16ToScalar(text, span.end) };
}
