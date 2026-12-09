export const SPEECH_PROFILES = Object.freeze({
  hotte: Object.freeze({ rate: 0.95, pitch: 0.95, volume: 1, dialect: 50 }),
  standard: Object.freeze({ rate: 1, pitch: 1, volume: 1, dialect: 0 })
});

export const SPEECH_SETTING_LIMITS = Object.freeze({
  rate: Object.freeze({ min: 0.65, max: 1.35, step: 0.05 }),
  pitch: Object.freeze({ min: 0.6, max: 1.4, step: 0.01 }),
  volume: Object.freeze({ min: 0, max: 1, step: 0.05 }),
  dialect: Object.freeze({ min: 0, max: 100, step: 5 })
});

export function speechSettings(settings = {}, style = 'hotte') {
  const defaults = SPEECH_PROFILES[style] || SPEECH_PROFILES.hotte;
  return Object.fromEntries(Object.entries(SPEECH_SETTING_LIMITS).map(([name, { min, max }]) => {
    const value = settings?.[name];
    const number = typeof value === 'string' && value.trim() ? Number(value) : value;
    return [name, Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : defaults[name]];
  }));
}

export const SPEECH_PREVIEWS = Object.freeze([
  Object.freeze({ id: 'greeting', label: 'Begrüßung', text: 'Moin, ich bin Hotte. Schön, dass du da bist. Guck mal, das kriegen wir zusammen hin.' }),
  Object.freeze({ id: 'explanation', label: 'Ausführliche Erklärung', text: 'Guck mal, das geht Schritt für Schritt. Erst klären wir, was du brauchst. Dann schauen wir gemeinsam, welche Möglichkeit am besten passt. Wenn etwas nicht klar ist, gehen wir noch mal in Ruhe durch, was fehlt.' }),
  Object.freeze({ id: 'information', label: 'Sachliche Information', text: 'Der Termin ist am 9. Dezember 2026 um 14:30 Uhr. Die Teilnahme kostet 24,50 Euro. Darin sind z. B. die Unterlagen enthalten.' })
]);
export const SPEECH_PREVIEW = SPEECH_PREVIEWS[0].text;

// Browsers expose no voice gender. These names and explicit labels identify known voices.
const MALE_NAME = /(?:^|[^\p{L}\p{M}])(?:achim|bernd|christoph|conrad|florian|hans|jan|jonas|killian|klaus|markus|ralf|stefan|yannick)(?=$|[^\p{L}\p{M}]|(?:multilingual)?neural)/iu;
const MALE_LABEL = /\bmale\b|(?:^|[^\p{L}])männlich(?=$|[^\p{L}])/iu;
const FEMALE_LABEL = /\bfemale\b|(?:^|[^\p{L}])weiblich(?=$|[^\p{L}])/iu;
const HOTTE_PREFERRED = /(?:^|[^\p{L}\p{M}])(?:markus|conrad|hans|stefan|yannick)(?=$|[^\p{L}\p{M}]|neural)/iu;
const collator = new Intl.Collator('de', { sensitivity: 'base' });

function voiceRank(voice) {
  return (voice.localService === true ? 8 : 0) + (/^de[-_]de$/i.test(voice.lang) ? 4 : 0) + (voice.default === true ? 1 : 0);
}

export function germanVoices(voices, localOnly = false) {
  return Array.from(voices || []).filter(voice =>
    /^de(?:[-_]|$)/i.test(voice?.lang || '') && (!localOnly || voice.localService === true)
  ).sort((a, b) => voiceRank(b) - voiceRank(a) || collator.compare(a.name, b.name) || collator.compare(a.voiceURI, b.voiceURI));
}

export function maleGermanVoices(voices, localOnly = false) {
  return germanVoices(voices, localOnly).filter(voice => {
    const label = [voice.name, voice.voiceURI].filter(Boolean).join(' ');
    return !FEMALE_LABEL.test(label) && (MALE_NAME.test(label) || MALE_LABEL.test(label));
  }).sort((a, b) => {
    const preference = voice => voiceRank(voice) + (HOTTE_PREFERRED.test(voice.name || '') ? 2 : 0);
    return preference(b) - preference(a);
  });
}

export function selectSpeechVoice(voices, style = 'hotte', voiceURI = '') {
  const candidates = style === 'standard' ? germanVoices(voices) : maleGermanVoices(voices);
  return (voiceURI && candidates.find(voice => voice.voiceURI === voiceURI)) || candidates[0] || null;
}

const DIALECT_RULES = new Map([
  ['ich weiß', ['ick weeß', 30]], ['guck mal', ['kiek mal', 28]], ['kriegen wir', ['kriegen wa', 45]],
  ['machen wir', ['machen wa', 50]], ['schauen wir', ['kieken wa', 68]], ['wir haben', ['wir ham', 69]],
  ['ich', ['ick', 15]], ['nicht', ['nich', 25]], ['das', ['dit', 36]], ['was', ['wat', 34]],
  ['ist', ['is', 38]], ['gut', ['jut', 42]], ['guck', ['kiek', 44]], ['geht', ['jeht', 45]],
  ['genau', ['jenau', 49]], ['etwas', ['wat', 63]], ['auch', ['ooch', 63]], ['jetzt', ['jetz', 67]],
  ['ganz', ['janz', 68]], ['mal', ['ma', 72]], ['auf', ['uff', 74]], ['nichts', ['nüscht', 76]],
  ['ein', ['een', 78]], ['eine', ['eene', 78]], ['einen', ['eenen', 80]], ['einem', ['eenem', 82]],
  ['gute', ['jute', 80]], ['guten', ['juten', 80]], ['bisschen', ['bissken', 84]], ['gibt', ['jibt', 85]]
]);
const DIALECT_PATTERN = /(?<![\p{L}\p{M}])(?:ich weiß|guck mal|kriegen wir|machen wir|schauen wir|wir haben)(?![\p{L}\p{M}])|[\p{L}\p{M}]+/giu;
const QUOTED_TEXT = /„[^“\n]*“|“[^”\n]*”|»[^«\n]*«|«[^»\n]*»|‚[^‘\n]*‘|"[^"\n]*"/gu;

function dialectVariant(original, strength) {
  const normalized = original.toLowerCase();
  const registered = DIALECT_RULES.get(normalized);
  if (!registered || strength < registered[1]) {
    return original.includes(' ') ? original.split(' ').map(word => dialectVariant(word, strength)).join(' ') : original;
  }
  const replacement = registered[0];
  if (original === original.toUpperCase()) return replacement.toUpperCase();
  if (original[0] === original[0].toUpperCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

const SMALL = ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];
const MONTHS = ['', 'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTH_NAMES = MONTHS.slice(1).join('|');
const TEXTUAL_DATE = new RegExp('\\b(\\d{1,2})\\.\\s+(' + MONTH_NAMES + ')(?:[ \\t]+(\\d{4})\\b)?', 'giu');
const MONTH_START = new RegExp('^(?:' + MONTH_NAMES + ')\\b', 'iu');
const UNGROUP = /[. \u00a0\u202f]/gu;
const FORMATTED_NUMBER = '([+-]?(?:\\d{1,3}(?:[. \\u00a0\\u202f]\\d{3})+|\\d+))(?:,(\\d+))?';
const EURO_SUFFIX = new RegExp(FORMATTED_NUMBER + '[ \\u00a0\\u202f]*(?:€|EUR\\b|Euro\\b)', 'giu');
const EURO_PREFIX = new RegExp('€[ \\u00a0\\u202f]*' + FORMATTED_NUMBER, 'gu');
const PERCENT = new RegExp(FORMATTED_NUMBER + '[ \\u00a0\\u202f]*%', 'gu');

function numberWords(number, joined = false) {
  if (number === 1 && joined) return 'ein';
  if (number < 20) return SMALL[number];
  if (number < 100) return (number % 10 ? numberWords(number % 10, true) + 'und' : '') + TENS[Math.floor(number / 10)];
  if (number < 1000) return numberWords(Math.floor(number / 100), true) + 'hundert' + (number % 100 ? numberWords(number % 100) : '');
  if (number < 1_000_000) return numberWords(Math.floor(number / 1000), true) + 'tausend' + (number % 1000 ? numberWords(number % 1000) : '');
  return String(number);
}

function readInteger(number, joined = false) {
  const value = number.replace(UNGROUP, '');
  const sign = value[0] === '-' ? 'minus ' : value[0] === '+' ? 'plus ' : '';
  const magnitude = Math.abs(Number(value));
  return sign + (magnitude < 1_000_000 ? numberWords(magnitude, joined) : value.replace(/^[+-]/u, ''));
}

function decimalDigits(digits) {
  return [...digits].map(digit => SMALL[Number(digit)]).join(' ');
}

function readEuro(_match, whole, cents) {
  if (cents?.length > 2) return readInteger(whole) + ' Komma ' + decimalDigits(cents) + ' Euro';
  const remainder = Number((cents || '').padEnd(2, '0'));
  return readInteger(whole, true) + ' Euro' + (remainder ? ' und ' + numberWords(remainder, true) + ' Cent' : '');
}

function readDate(match, day, month, year, offset, text) {
  const date = new Date(Date.UTC(Number(year || 2000), Number(month) - 1, Number(day)));
  if (date.getUTCDate() !== Number(day) || date.getUTCMonth() !== Number(month) - 1) return match;
  const number = Number(day);
  const irregular = { 1: 'erst', 3: 'dritt', 7: 'siebt', 8: 'acht' };
  const ordinal = irregular[number] || numberWords(number) + (number < 20 ? 't' : 'st');
  const preceding = text.slice(Math.max(0, offset - 30), offset);
  const suffix = /\b(?:am|vom|zum|dem|den|einem)\s+$/iu.test(preceding) ? 'en' : /\b(?:der|die|das)\s+$/iu.test(preceding) ? 'e' : 'er';
  return ordinal + suffix + ' ' + MONTHS[Number(month)] + (year ? ' ' + numberWords(Number(year)) : '');
}

const ABBREVIATIONS = [
  [/\bz\.\s*B\./giu, 'zum Beispiel'], [/\bu\.\s*a\./giu, 'unter anderem'], [/\bd\.\s*h\./giu, 'das heißt'],
  [/\bu\.\s*U\./giu, 'unter Umständen'], [/\bbzw\./giu, 'beziehungsweise'], [/\bca\./giu, 'circa'],
  [/\bggf\./giu, 'gegebenenfalls'], [/\binkl\./giu, 'inklusive'], [/\bzzgl\./giu, 'zuzüglich'], [/\busw\./giu, 'und so weiter'],
  [/\bDr\./gu, 'Doktor'], [/\bProf\./gu, 'Professor'], [/\bNr\./gu, 'Nummer']
];

function verbalize(text, strength) {
  let spoken = text;
  for (const [pattern, expanded] of ABBREVIATIONS) {
    spoken = spoken.replace(pattern, original =>
      /^[A-ZÄÖÜ]/u.test(original) ? expanded[0].toUpperCase() + expanded.slice(1) : expanded);
  }
  spoken = spoken.replace(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/gu, readDate)
    .replace(TEXTUAL_DATE, (match, day, month, year, offset, input) =>
      readDate(match, day, MONTHS.findIndex(name => name.toLowerCase() === month.toLowerCase()), year, offset, input))
    .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\s+Uhr\b/gu, (_match, hour, minute) =>
      numberWords(Number(hour)) + ' Uhr' + (Number(minute) ? ' ' + numberWords(Number(minute)) : ''))
    .replace(EURO_SUFFIX, readEuro)
    .replace(EURO_PREFIX, readEuro)
    .replace(PERCENT, (_match, whole, decimal) => readInteger(whole) + (decimal ? ' Komma ' + decimalDigits(decimal) : '') + ' Prozent')
    .replace(/(\d)[ \t]*[×*·][ \t]*(?=\d)/gu, '$1 mal ');
  if (!strength) return spoken;
  const perSentence = strength >= 85 ? Infinity : strength < 40 ? 1 : 2;
  return spoken.split(/(?<=[.!?…])(\s+)/u).map((sentence, index) => {
    if (index % 2) return sentence;
    let remaining = perSentence;
    return sentence.replace(DIALECT_PATTERN, original => {
      if (!remaining) return original;
      const variant = dialectVariant(original, strength);
      if (variant !== original) remaining--;
      return variant;
    });
  }).join('');
}

function speakProse(text, strength) {
  let spoken = '';
  let position = 0;
  for (const quote of text.matchAll(QUOTED_TEXT)) {
    spoken += verbalize(text.slice(position, quote.index), strength) + quote[0];
    position = quote.index + quote[0].length;
  }
  return spoken + verbalize(text.slice(position), strength);
}

function nonCodeLines(text) {
  const lines = [];
  let fence = null;
  for (const raw of String(text ?? '').replace(/\r\n?/gu, '\n').split('\n')) {
    const line = raw.replace(/^(?:[ \t]{0,3}>[ \t]?)+/u, '');
    const marker = line.match(/^[ \t]{0,3}(\x60{3,}|~{3,})(.*)$/u);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
    } else if (marker && (marker[1][0] === '~' || !marker[2].includes('\x60'))) {
      fence = marker[1];
      lines.push({ text: '', quoted: false });
    } else {
      lines.push({ text: line, quoted: line !== raw });
    }
  }
  return lines;
}

function omitInlineCode(text) {
  return text.replace(/(?<!\x60)(\x60+)(?!\x60)[^\n]*?(?<!\x60)\1(?!\x60)/gu, ' ')
    .replace(/<code\b[^>]*>[^\n]*?<\/code>/giu, ' ');
}

function inlineText(text) {
  return omitInlineCode(text)
    .replace(/!?\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu, '$1')
    .replace(/!?\[([^\]\n]+)\]\[[^\]\n]*\]/gu, '$1')
    .replace(/\[(?:\d+(?:[ ,–-]+\d+)*|\^[^\]\n]+)\]/gu, '')
    .replace(/<?https?:\/\/[^\s<>]*[^\s<>.,!?;:)\]]>?/giu, '')
    .replace(/\b[^\s@<>]+@[a-z\d.-]+\.[a-z]{2,}\b/giu, 'E-Mail-Adresse')
    .replace(/<\/?[a-z][^>]*>/giu, '')
    .replace(/(\*\*\*|___|\*\*|__|~~)(\S(?:.*?\S)?)\1/gu, '$2')
    .replace(/(?<![\p{L}\p{N}])([*_])([^*_\n]+)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/\\([\\\x60*_!\[\]{}()#|>])/gu, '$1')
    .replace(/[ \t]+/gu, ' ').replace(/ +(?=[,.;!?])/gu, '').trim();
}

function tableCells(line) {
  return omitInlineCode(line).trim().replace(/^\||(?<!\\)\|$/gu, '').split(/(?<!\\)\|/u).map(cell => cell.trim());
}

function tableDelimiter(line) {
  return Boolean(line?.includes('|')) && tableCells(line).every(cell => /^:?-{3,}:?$/u.test(cell));
}

function finishPhrase(text) {
  return /[.!?…]["“”’'»«)\]]*$/u.test(text) ? text : text + '.';
}

export function speechText(text, style = 'hotte', dialectStrength = SPEECH_PROFILES.hotte.dialect) {
  const strength = style === 'hotte' ? speechSettings({ dialect: dialectStrength }).dialect : 0;
  const lines = nonCodeLines(text);
  const blocks = [];
  let paragraph = [];
  let paragraphQuoted = false;
  function flush() {
    if (paragraph.length) blocks.push({ text: paragraph.join(' '), quoted: paragraphQuoted });
    paragraph = [];
  }
  for (let index = 0; index < lines.length; index += 1) {
    const { text: raw, quoted } = lines[index];
    if (raw.includes('|') && tableDelimiter(lines[index + 1]?.text)) {
      flush();
      const headings = tableCells(raw).map(inlineText);
      index += 2;
      while (index < lines.length && lines[index].text.includes('|') && lines[index].text.trim()) {
        const values = tableCells(lines[index].text).map(inlineText).flatMap((value, column) =>
          value ? [headings[column] ? headings[column] + ': ' + value : value] : []);
        if (values.length) blocks.push({ text: finishPhrase(values.join('. ')), quoted });
        index += 1;
      }
      index -= 1;
      continue;
    }
    if (!raw.trim() || tableDelimiter(raw) || /^\s*(?:[-*_][ \t]*){3,}$/u.test(raw) || /^\s*\[\^?[^\]]+\]:\s/u.test(raw)) {
      flush();
      continue;
    }
    const heading = raw.match(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*$/u);
    const item = raw.match(/^[ \t]*(?:[-+*]|(\d+)[.)])[ \t]+(?:\[[ xX]\][ \t]+)?(.+)$/u);
    const plain = inlineText(heading?.[1] ?? item?.[2] ?? raw).replace(/[ \t]+\|[ \t]+/gu, ', ');
    if (!plain) continue;
    if (heading || item) {
      flush();
      blocks.push({ text: finishPhrase((item?.[1] ? 'Punkt ' + item[1] + ': ' : '') + plain), quoted });
    } else {
      if (paragraphQuoted !== quoted) flush();
      paragraphQuoted = quoted;
      paragraph.push(plain);
    }
  }
  flush();
  return blocks.map(block => block.quoted ? block.text : speakProse(block.text, strength)).join('\n\n');
}

const MAX_SEGMENT_LENGTH = 260;
const ABBREVIATION_END = /(?:^|\s)(?:[A-Za-zÄÖÜäöü]|Dr|Prof|Nr|ca|bzw|ggf|inkl|usw)\.$/iu;

function sentenceParts(paragraph) {
  const sentences = [];
  let start = 0;
  for (const match of paragraph.matchAll(/([.!?…]+)["“”’'»«)\]]*(?=\s|$)/gu)) {
    const end = match.index + match[0].length;
    const candidate = paragraph.slice(start, end).trim();
    const following = paragraph.slice(end).trimStart();
    if (following && match[1] === '.' && (ABBREVIATION_END.test(candidate) ||
      /\d\.$/u.test(candidate) && MONTH_START.test(following))) continue;
    if (candidate) sentences.push(candidate);
    start = end;
  }
  const remainder = paragraph.slice(start).trim();
  if (remainder) sentences.push(remainder);
  return sentences;
}

function splitLong(text, limit) {
  const pieces = [];
  let remainder = text;
  while (remainder.length > limit) {
    const window = remainder.slice(0, limit + 1);
    const boundary = [...window.matchAll(/[,;:–—](?=\s)/gu)].at(-1);
    const space = window.lastIndexOf(' ', limit);
    let end = boundary && boundary.index >= limit / 2 ? boundary.index + 1 : space > 0 ? space : limit;
    if (/[\ud800-\udbff]/u.test(remainder[end - 1])) end -= 1;
    pieces.push(remainder.slice(0, end).trim());
    remainder = remainder.slice(end).trimStart();
  }
  if (remainder) pieces.push(remainder);
  return pieces;
}

export function speechSegments(text, limit = MAX_SEGMENT_LENGTH) {
  const segments = [];
  for (const block of String(text ?? '').trim().split(/\n[ \t]*\n+/u)) {
    const paragraph = block.replace(/\s+/gu, ' ').trim();
    let pending = '';
    for (const sentence of sentenceParts(paragraph)) {
      if (pending && pending.length + sentence.length + 1 > limit) {
        segments.push(pending);
        pending = '';
      }
      if (sentence.length > limit) {
        const pieces = splitLong(sentence, limit);
        pending = pieces.pop();
        segments.push(...pieces);
      } else {
        pending = pending ? pending + ' ' + sentence : sentence;
      }
    }
    if (pending) segments.push(pending);
  }
  return segments;
}
