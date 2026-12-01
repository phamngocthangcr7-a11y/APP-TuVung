import { getCommonSenses } from '../data/commonSenses';
import { batchExamples } from '../data/batchExamples';
import { BUILTIN_SETS } from '../data/defaultVocab';
import { CURATED_TOEIC_EXAMPLES, correctVietnameseSpelling, isBadTemplateSentence, lookupEnglishWord } from './dictionary';

export const wordKey = text => (text || '').trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();

const library = new Map(BUILTIN_SETS.flatMap(set => set.words).map(card => [wordKey(card.word), card]));
const posNames = { n: 'noun', v: 'verb', adjective: 'adj', adverb: 'adv', phrase: 'phr' };
export const normalizePos = pos => posNames[pos] || pos || '';

export function localSuggestion(word) {
  const key = wordKey(word);
  if (batchExamples.has(key)) return batchExamples.get(key);
  const entry = Object.hasOwn(CURATED_TOEIC_EXAMPLES, key) ? CURATED_TOEIC_EXAMPLES[key] : null;
  if (entry) return { ...entry, exampleTranslation: entry.translation, partOfSpeech: normalizePos(entry.partOfSpeech) };
  const card = library.get(key);
  if (!card) return {};
  // Built-in decks also contain Vietnamese pronunciation hints, which are not IPA.
  return { meaning: card.meaning, example: card.example, exampleTranslation: card.exampleTranslation,
    partOfSpeech: card.partOfSpeech === 'phr' ? 'phr' : '' };
}

export function fillMissing(card, suggestion) {
  const result = { ...card };
  for (const field of ['meaning', 'partOfSpeech', 'pronunciation', 'example']) {
    if (!result[field]?.trim() && suggestion[field]) result[field] = suggestion[field];
  }
  if (!result.exampleTranslation?.trim() && result.example?.trim() === suggestion.example?.trim()) {
    result.exampleTranslation = suggestion.exampleTranslation || '';
  }
  return result;
}

export async function suggestCard(card, signal) {
  const local = fillMissing(card, localSuggestion(card.word));
  if (!cardError(local)) return local;
  const found = await lookupEnglishWord(card.word, signal);
  return fillMissing(local, { ...found, pronunciation: found.phonetic });
}

const knownWords = [...new Set([...batchExamples.keys(), ...Object.keys(CURATED_TOEIC_EXAMPLES), ...library.keys()])];

function oneEditApart(input, candidate) {
  if (Math.abs(input.length - candidate.length) > 1) return false;
  let i = 0;
  while (i < input.length && input[i] === candidate[i]) i++;
  if (input.length === candidate.length) {
    return input.slice(i + 1) === candidate.slice(i + 1) ||
      (input[i] === candidate[i + 1] && input[i + 1] === candidate[i] &&
       input.slice(i + 2) === candidate.slice(i + 2));
  }
  return input.length > candidate.length
    ? input.slice(i + 1) === candidate.slice(i)
    : input.slice(i) === candidate.slice(i + 1);
}

export const meaningParts = text => (text || '').split(/[,;/]/).map(wordKey).filter(Boolean);

export function reviewBatchCard(card) {
  const key = wordKey(card.word);
  const local = localSuggestion(key);
  const known = Boolean(local.meaning || getCommonSenses(key).length);
  const spellings = !known && !card.reference?.meaning && /^[a-z][a-z -]{3,}$/i.test(key)
    ? knownWords.filter(word => oneEditApart(key, word)).slice(0, 3) : [];
  const senses = getCommonSenses(key);
  const included = new Set(senses.flatMap(item => meaningParts(item.meaning)));
  for (const meaning of [local.meaning, ...(card.reference?.allMeanings || []), card.reference?.meaning]) {
    if (!meaning || meaningParts(meaning).every(part => included.has(part))) continue;
    senses.push({ meaning });
    meaningParts(meaning).forEach(part => included.add(part));
  }
  const entered = meaningParts(card.meaning);
  const unmatched = entered.filter(part => ![...included].some(reference =>
    reference === part || (part.split(' ').length >= 2 && (' ' + reference + ' ').includes(' ' + part + ' '))
  ));
  const viSpelling = correctVietnameseSpelling(card.meaning);
  return {
    spellings, senses, known,
    different: Boolean(included.size && entered.length && unmatched.length),
    viSpelling: viSpelling && wordKey(viSpelling) !== wordKey(card.meaning) ? viSpelling : ''
  };
}

export async function lookupBatchCard(card, signal) {
  const local = fillMissing(card, localSuggestion(card.word));
  if (!cardError(local) && reviewBatchCard(local).known) return local;
  const reference = await lookupEnglishWord(card.word, signal, { example: local.example, skipPronunciation: true });
  const meaning = wordKey(reference.meaning) === wordKey(card.word) ? '' : reference.meaning;
  return { ...fillMissing(local, { ...reference, meaning, pronunciation: reference.phonetic }), reference };
}

export function studyCardError(card) {
  if (!/[a-z]/i.test(card.word)) return 'Nhập từ hoặc cụm từ tiếng Anh.';
  if (!card.meaning?.trim() || /^\(Từ mới(?: chưa dịch)?\)$/i.test(card.meaning.trim())) return 'Bổ sung nghĩa tiếng Việt.';
  return '';
}

export function cardError(card) {
  const required = studyCardError(card);
  if (required) return required;
  if (!card.example?.trim()) return 'Bổ sung câu ví dụ tiếng Anh.';
  if (!card.exampleTranslation?.trim()) return 'Bổ sung bản dịch của câu ví dụ.';
  if (isBadTemplateSentence(card.example, card.exampleTranslation)) return 'Thay câu mẫu cũ bằng một ví dụ theo ngữ cảnh.';
  return '';
}

export function completeBatchCard(saved, incoming) {
  if (!saved) return incoming;
  if (!cardError(saved)) return saved;
  const combined = fillMissing(studyCardError(saved) ? { ...saved, meaning: '' } : saved, incoming);
  if (cardError(combined) && !cardError(incoming)) {
    // Keep a sentence and its translation together when replacing an incomplete pair.
    return { ...combined, example: incoming.example, exampleTranslation: incoming.exampleTranslation };
  }
  return combined;
}

export function mergeBatchRows(first, next) {
  const merged = fillMissing(studyCardError(first) ? { ...first, meaning: '' } : first, next);
  const existing = new Set(meaningParts(merged.meaning));
  const extra = studyCardError(next) ? [] : next.meaning.split(/[,;/]/)
    .map(part => part.trim()).filter(part => part && !existing.has(wordKey(part)));
  if (extra.length) merged.meaning = [merged.meaning, extra.join(', ')].filter(Boolean).join('; ');
  if (cardError(merged) && !cardError(next)) {
    merged.example = next.example;
    merged.exampleTranslation = next.exampleTranslation;
  }
  return merged;
}

const hasVietnamese = token => /[\u0300-\u0303\u0306\u0309\u031b\u0323đĐ]/u.test(token.normalize('NFD'));
const englishSentence = /^[A-Z][A-Za-z'’-]*(?:\s|$)/;

function parseUnseparatedRow(line) {
  const tokens = line.split(/\s+/);
  const firstVietnamese = tokens.findIndex(hasVietnamese);
  if (firstVietnamese < 1) return [line];

  // Text copied from a table can lose its separators. Recover its bilingual
  // boundary only when the Vietnamese text starts with a recognizable marker.
  let meaningStart = firstVietnamese > 1 && /^(xe|pin)$/i.test(tokens[firstVietnamese - 1])
    ? firstVietnamese - 1 : firstVietnamese;
  for (let boundary = firstVietnamese; boundary > 0; boundary--) {
    if (localSuggestion(tokens.slice(0, boundary).join(' ')).meaning) {
      meaningStart = boundary;
      break;
    }
  }
  const word = tokens.slice(0, meaningStart).join(' ');
  const rest = tokens.slice(meaningStart).join(' ');
  const exampleStart = rest.search(/\s(?=[A-Z][A-Za-z'’-]*\s)/);
  if (exampleStart < 0) return [word, rest];
  const example = rest.slice(exampleStart + 1).match(/^(.+?[.!?])(?:\s+|$)(.*)$/);
  if (!example || !englishSentence.test(example[1]) || hasVietnamese(example[1]) ||
      (example[2] && !hasVietnamese(example[2]))) return [word, rest];
  return [word, rest.slice(0, exampleStart), example[1], example[2]];
}

export function parseBatch(text) {
  return text.split(/\r?\n/).map(line => line.trimStart()).filter(line => line.trim() && !/^(?:#|\/\/)/.test(line)).map(line => {
    const clean = line.replace(/^(?:\d+[./):]|[•*+-]|\[\d+\])\s+/, '');
    const separator = clean.includes('\t') ? '\t' : clean.includes('|') ? '|' : /\s+[-–—]\s+|\s*(?:=>|->|→|=|:)\s*/;
    const colon = clean.indexOf(':');
    const fieldsWithSeparators = !clean.includes('\t') && !clean.includes('|') && colon > 0
      ? [clean.slice(0, colon), clean.slice(colon + 1)] : clean.split(separator);
    let fields = fieldsWithSeparators.map(value => value.trim());
    if (fields.length === 1) fields = parseUnseparatedRow(clean.trim());
    if (fields.length === 1) {
      const loose = clean.match(/^(.+?)(?:\s{2,}|\s*[;/]\s*)(.+)$/);
      if (loose) fields = [loose[1].trim(), loose[2].trim()];
    }
    if (fields.length === 1 && clean.includes(',')) {
      const comma = clean.indexOf(',');
      fields = [clean.slice(0, comma).trim(), clean.slice(comma + 1).trim()];
    }
    const [word, meaning = '', example = '', exampleTranslation = '', partOfSpeech = '', pronunciation = ''] = fields;
    const corrected = wordKey(word) === 'alteranative' ? 'alternative' : word;
    const key = wordKey(corrected);
    const knownMeaning = { nevertheless: /^mặc dù$/i, rarely: /^hiến khi$/i,
      troubleshoot: /sữa lỗi/i, portable: /^đi động/i }[key];
    const correctedMeaning = knownMeaning instanceof RegExp && knownMeaning.test(meaning);
    const fixedMeaning = key === 'charge' ? meaning.replace(/chả phí/giu, 'trả phí') : meaning;
    return fillMissing({
      word: corrected, meaning: correctedMeaning ? '' : fixedMeaning, example, exampleTranslation, partOfSpeech, pronunciation,
      originalWord: corrected !== word ? word : '',
      originalMeaning: correctedMeaning || fixedMeaning !== meaning ? meaning : ''
    }, localSuggestion(corrected));
  });
}
