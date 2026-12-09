export const SPEECH_PROFILES = Object.freeze({
  hotte: Object.freeze({rate: 0.9, pitch: 0.84}),
  standard: Object.freeze({rate: 1, pitch: 1})
});

export const SPEECH_PREVIEW = 'Moin, ich bin Hotte. Guck mal, das ist doch gut, oder? Wenn etwas nicht klappt, kriegen wir das zusammen hin.';

const DIALECT_WORDS = new Map(Object.entries({
  ich: 'ick',
  das: 'det',
  was: 'wat',
  etwas: 'wat',
  nichts: 'nüscht',
  nicht: 'nich',
  ist: 'is',
  gut: 'jut',
  gute: 'jute',
  guten: 'juten',
  ganz: 'janz',
  genau: 'jenau',
  auf: 'uff',
  auch: 'ooch',
  ein: 'een',
  eine: 'eene',
  einen: 'eenen',
  einem: 'eenem',
  mal: 'ma',
  bisschen: 'bissken',
  jetzt: 'jetz',
  guck: 'kiek',
  gucken: 'kieken',
  guckst: 'kiekst',
  sage: 'saje',
  sag: 'sach',
  sagt: 'sacht',
  gibt: 'jibt',
  geht: 'jeht',
  gehen: 'jehen'
}));

const DIALECT_PHRASES = new Map(Object.entries({
  'ich weiß': 'ick weeß',
  'wir haben': 'wir ham',
  'machen wir': 'machen wa',
  'kriegen wir': 'kriegen wa',
  'schauen wir': 'kieken wa'
}));

// Names are an optional preference for Hotte. Browsers expose no voice age or gender.
const HOTTE_VOICE_NAME = /\b(?:markus|yannick|hans|conrad|stefan|achim|klaus|großvater|grandpa)\b/i;
const MAX_SPEECH_LENGTH = 12000;
const MAX_SEGMENT_LENGTH = 220;

function matchedCase(original, replacement) {
  if (original === original.toUpperCase()) return replacement.toUpperCase();
  if (original[0] === original[0].toUpperCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

function dialect(text) {
  return text.replace(
    /(?<![\p{L}\p{M}])(?:ich weiß|wir haben|machen wir|kriegen wir|schauen wir)(?![\p{L}\p{M}])|[\p{L}\p{M}]+/giu,
    original => {
      const key = original.toLowerCase();
      const replacement = DIALECT_PHRASES.get(key) || DIALECT_WORDS.get(key);
      return replacement ? matchedCase(original, replacement) : original;
    }
  );
}

function speechMarkup(text) {
  return text
    .replace(/^\s*\|[ \t:|-]+\|[ \t]*$/gm, '')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]+|[-+*][ \t]+)/gm, '')
    .replace(/\*\*(\S[^*\n]*?)\*\*|__(\S[^_\n]*?)__/g, '$1$2')
    .replace(/(^|\s)[*_](\S[^*_\n]*?)[*_](?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/\[(?:\d+(?:[ ,–-]+\d+)*)\]/g, '')
    .replace(/^[ \t]*\|[ \t]*|[ \t]*\|[ \t]*$/gm, '')
    .replace(/[ \t]*\|[ \t]*/g, ', ');
}

export function speechText(text, style = 'hotte') {
  const cleaned = String(text ?? '').slice(0, MAX_SPEECH_LENGTH).replace(/[\uD800-\uDBFF]$/, '')
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|~~~[\s\S]*?(?:~~~|$)/g, '\nCodeblock.\n')
    .replace(/!?\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi, '$1')
    .replace(/https?:\/\/[^\s<>\x60]+/gi, '')
    .replace(/\b[^\s@<>]+@[a-z\d.-]+\.[a-z]{2,}\b/gi, 'E-Mail-Adresse');
  return cleaned.split(/(\x60[^\x60\n]+\x60)/g).map((part, index) => {
    if (index % 2) return part.slice(1, -1);
    const plain = speechMarkup(part);
    return (style === 'hotte' ? dialect(plain) : plain)
      .replace(/(\d)[ \t]*[×*·][ \t]*(?=\d)/g, '$1 mal ');
  }).join('').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}

export function speechSegments(text) {
  const segments = [];
  let pending = '';
  for (const sentence of String(text ?? '').trim().split(/(?<=[.!?…])\s+|\n+/u)) {
    if (!sentence) continue;
    if (pending && pending.length + sentence.length + 1 <= MAX_SEGMENT_LENGTH) {
      pending += ' ' + sentence;
      continue;
    }
    if (pending) segments.push(pending);
    pending = sentence;
    while (pending.length > MAX_SEGMENT_LENGTH) {
      const gap = pending.lastIndexOf(' ', MAX_SEGMENT_LENGTH);
      let end = gap > 0 ? gap : MAX_SEGMENT_LENGTH;
      const last = pending.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
      segments.push(pending.slice(0, end));
      pending = pending.slice(end).trimStart();
    }
  }
  if (pending) segments.push(pending);
  return segments;
}

export function germanVoices(voices, localOnly = false) {
  return Array.from(voices || []).filter(voice =>
    /^de(?:[-_]|$)/i.test(voice?.lang || '') && (!localOnly || voice.localService === true)
  );
}

export function selectSpeechVoice(voices, style = 'hotte', voiceURI = '') {
  const candidates = germanVoices(voices);
  const preferred = voiceURI && candidates.find(voice => voice.voiceURI === voiceURI);
  if (preferred) return preferred;
  function preference(voice) {
    return (voice.localService === true ? 16 : 0)
      + (/^de[-_]de$/i.test(voice.lang) ? 8 : 0)
      + (style === 'hotte' && HOTTE_VOICE_NAME.test(voice.name || '') ? 4 : 0)
      + (voice.default === true ? 1 : 0);
  }
  return candidates.reduce((best, voice) => !best || preference(voice) > preference(best) ? voice : best, null);
}
