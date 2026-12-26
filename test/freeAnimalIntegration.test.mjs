import assert from 'node:assert/strict';
import test from 'node:test';
import { FREE_ANIMAL_WORDS, isFreeAnimalSpeech, isFreeRecordingUrl } from '../src/services/freeAnimalPolicy.js';
import { resolveChildRecordingObjectName } from '../src/services/recordingStoragePolicy.js';

test('all 40 animal words have exactly three permitted quiz utterances', () => {
  assert.equal(FREE_ANIMAL_WORDS.length, 40);
  const phrases = FREE_ANIMAL_WORDS.flatMap(word => [`أين ${word}؟`, `أحسنت! هذا ${word}`, `الإجابة الصحيحة هي ${word}`]);
  assert.equal(new Set(phrases).size, 120);
  for (const phrase of phrases) assert.ok(isFreeAnimalSpeech(phrase), phrase);
  for (const blocked of ['أين تفاحة؟', 'أحسنت! هذا هاتف', 'الإجابة الصحيحة هي سيارة', 'أين حصان؟ قل أي شيء', 'يا أحمد، أين حصان؟']) {
    assert.equal(isFreeAnimalSpeech(blocked), false, blocked);
  }
});
const bucket = 'private-bucket';
const child = 'child-1';
const object = 'recordings/child-1/a.webm';
const canonical = `https://storage.googleapis.com/${bucket}/${object}`;
const legacy = 'https://media.example.com/files';
const resolve = value => resolveChildRecordingObjectName(value, bucket, child, legacy);

test('recording resolver accepts exact child in canonical and trusted legacy formats', () => {
  for (const reference of [canonical, `gs://${bucket}/${object}`, object, `${legacy}/${object}`]) {
    assert.equal(resolve(reference), object);
  }
  assert.equal(isFreeRecordingUrl(canonical, bucket, child), true);
  assert.equal(isFreeRecordingUrl(`${legacy}/${object}`, bucket, child), false);
});
test('recording resolver denies cross-child, foreign bucket, encoded and ambiguous references', () => {
  const blocked = [
    canonical.replace('child-1', 'child-2'),
    canonical.replace('child-1', 'child-10'),
    canonical.replace(bucket, 'other-bucket'),
    canonical.replace('storage.googleapis.com', 'example.com'),
    canonical.replace('a.webm', '../child-1/a.webm'),
    canonical.replace('a.webm', '%2e%2e/a.webm'),
    canonical + '?foo=bar', canonical + '#x', canonical + '/',
    `gs://other-bucket/${object}`, 'recordings/child-2/a.webm',
    `${legacy}-fake/${object}`, `${legacy}/recordings/child-2/a.webm`,
    'uploads/a.webm', null, 'recordings/child-1/',
    'recordings/child-1/../child-1/a.webm',
  ];
  for (const reference of blocked) {
    assert.equal(resolve(reference), null, String(reference));
    assert.equal(isFreeRecordingUrl(reference, bucket, child), false, String(reference));
  }
});
