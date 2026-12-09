import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  germanVoices, maleGermanVoices, selectSpeechVoice, SPEECH_PREVIEW, SPEECH_PREVIEWS,
  speechSegments, speechSettings, speechText
} from '../speech.js';

function voice(name, lang = 'de-DE', localService = true, isDefault = false) {
  return { name, voiceURI: name, lang, localService, default: isDefault };
}

test('Hotte selects a known male German voice and never falls back to an unknown or female voice', () => {
  const anna = voice('Anna', 'de-DE', true, true);
  const generic = voice('Deutsch (Deutschland)');
  const markus = voice('Markus (Premium)');
  const conrad = voice('Microsoft Conrad Online (Natural) - German (Germany)', 'de-DE', false);
  const english = voice('Male Voice', 'en-US');
  const female = voice('German Female Voice');
  const listed = [anna, generic, english, conrad, markus, female];
  assert.deepEqual(maleGermanVoices(listed), [markus, conrad]);
  assert.deepEqual(maleGermanVoices(listed, true), [markus]);
  assert.equal(selectSpeechVoice(listed, 'hotte', anna.voiceURI), markus);
  assert.equal(selectSpeechVoice(listed, 'hotte', conrad.voiceURI), conrad);
  assert.equal(selectSpeechVoice([anna, generic, english, female], 'hotte'), null);
  assert.equal(selectSpeechVoice(listed, 'standard', anna.voiceURI), anna);
  assert.ok(germanVoices(listed, true).every(entry => entry.localService && entry.lang.startsWith('de')));
});

test('dialect is adjustable, German quotes stay verbatim and technical words stay intact', () => {
  const input = 'Ich weiß, das ist gut. Guck mal, das kriegen wir hin. Das funktioniert auch jetzt.';
  assert.equal(speechText(input, 'standard', 100), input);
  assert.equal(speechText(input, 'hotte', 0), input);
  assert.match(speechText(input, 'hotte', 55), /^Ick weeß, dit ist gut\. Kiek mal, dit kriegen wir hin\./u);
  assert.match(speechText(input, 'hotte', 100), /ooch jetz/u);
  assert.equal(speechText('Sie sagt: „Ich weiß, das ist gut.“', 'hotte', 100), 'Sie sagt: „Ich weiß, das ist gut.“');
  assert.equal(speechText('> Ich weiß, das ist gut.\n\nDas ist gut.', 'hotte', 100), 'Ich weiß, das ist gut.\n\nDit is jut.');
  assert.equal(speechText('Die Datenschutzrichtlinie bleibt unverändert.', 'hotte'), 'Die Datenschutzrichtlinie bleibt unverändert.');
});

test('skips code and markup and reads headings, table values, dates and amounts', () => {
  const input = [
    '## Übersicht', '', 'Die **Belege** stehen im [Verzeichnis](https://example.com/a_(b)) [1].',
    '```js', 'hiddenFence();', '```', 'Dieser Aufruf `privateInline()` wird ausgeblendet.', '',
    '| Beleg | Betrag |', '| :--- | ---: |', '| Rechnung `a|b` | 1.250,50 € |', '| Transport | 2,05 EUR |', '',
    'Am 09.12.2026 um 14:30 Uhr. Am 1. Mai haben wir frei. Z. B. 8,5 % Rabatt.'
  ].join('\n');
  const spoken = speechText(input, 'standard');
  assert.match(spoken, /Übersicht\.\n\nDie Belege stehen im Verzeichnis\./u);
  assert.match(spoken, /Beleg: Rechnung\. Betrag: eintausendzweihundertfünfzig Euro und fünfzig Cent\./u);
  assert.match(spoken, /Beleg: Transport\. Betrag: zwei Euro und fünf Cent\./u);
  assert.match(spoken, /Am neunten Dezember zweitausendsechsundzwanzig um vierzehn Uhr dreißig/u);
  assert.match(spoken, /Am ersten Mai/u);
  assert.match(spoken, /Zum Beispiel acht Komma fünf Prozent Rabatt/u);
  assert.doesNotMatch(spoken, /privateInline|hiddenFence|https|\*|\x60|\||\[1\]/u);
  assert.equal(speechText('~~~txt\nUnsichtbar\n~~~\n\n`auch_unsichtbar`'), '');
});

test('keeps wrapped lines together, respects paragraphs and splits long clauses cleanly', () => {
  const first = 'Am 1. Mai erklärt Dr. Müller\ndie nächsten Schritte. Bitte warte.';
  const second = 'Neue Information.';
  assert.deepEqual(speechSegments(first + '\n\n' + second), [first.replace('\n', ' '), second]);
  const clause = 'Wir betrachten zunächst alle Angaben, ' + 'einschließlich der vorhandenen Informationen '.repeat(4).trimEnd() + ', ';
  const long = clause + 'und prüfen danach die Ergebnisse in einer weiteren Runde. ' + 'Die Ergebnisse besprechen wir anschließend gemeinsam.';
  const parts = speechSegments(long);
  assert.ok(parts.length > 1);
  assert.ok(parts[0].endsWith(','));
  assert.equal(parts.join(' '), long);
  assert.ok(parts.every(part => part.length <= 260));
  assert.deepEqual(speechSegments(long, 640), [long]);
});

test('normalizes persisted settings and provides three selectable previews', () => {
  assert.deepEqual(speechSettings({ rate: '1.2', pitch: 19, volume: -1, dialect: 195 }), {
    rate: 1.2, pitch: 1.4, volume: 0, dialect: 100
  });
  assert.deepEqual(speechSettings(null, 'standard'), { rate: 1, pitch: 1, volume: 1, dialect: 0 });
  assert.deepEqual(SPEECH_PREVIEWS.map(preview => preview.id), ['greeting', 'explanation', 'information']);
  assert.equal(SPEECH_PREVIEW, SPEECH_PREVIEWS[0].text);
});
