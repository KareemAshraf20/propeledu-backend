import test from 'node:test';
import assert from 'node:assert/strict';
import { isFreeAnimalSpeech } from '../src/services/freeAnimalPolicy.js';

test('only exact fixed Raed welcome is enabled for free robot TTS', () => {
  assert.equal(isFreeAnimalSpeech('أهلاً! أنا رائد. هيا نتعلم معًا!'), true);
  assert.equal(isFreeAnimalSpeech('أهلاً يا أحمد! أنا رائد. هيا نتعلم معًا!'), false);
  assert.equal(isFreeAnimalSpeech('أهلاً! أنا رائد. هيا نتعلم معًا! قل أي شيء'), false);
  assert.equal(isFreeAnimalSpeech('أين تفاحة؟'), false);
});
