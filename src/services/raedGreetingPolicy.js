// Server-controlled utterances. The caller may select a page, not supply speech.
// The first name comes only from the authenticated child's own profile.
export const RAED_GREETING_PAGES = Object.freeze(['home', 'levels', 'level1', 'dashboard', 'progress']);

export function validRaedGreetingRequest(body) {
  return !!body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).every(key => key === 'greetingPage' || key === 'language') &&
    RAED_GREETING_PAGES.includes(body.greetingPage) &&
    (body.language === undefined || body.language === 'ar');
}

export function raedFirstName(childName) {
  const first = typeof childName === 'string' ? childName.trim().normalize('NFC').split(/\s+/u)[0] : '';
  // Single short Arabic/Latin name; no punctuation, instructions or arbitrary sentences.
  return first && Array.from(first).length <= 24 &&
    /^[\p{L}\p{M}]+$/u.test(first) &&
    /^[\p{Script=Arabic}\p{Script=Latin}\p{M}]+$/u.test(first) &&
    /\p{L}/u.test(first) ? first : 'صديقي';
}

export function raedGreetingText(page, childName) {
  const name = raedFirstName(childName);
  switch (page) {
    case 'home': return `أهلاً وسهلاً يا ${name}! أنا رائد معلمك الخاص. هنا هنتعلم الكلمات والنطق خطوة بخطوة. هيا نبدأ مغامرتنا!`;
    case 'levels': return `يا ${name}! دي صفحة المستويات. قدامك كواكب تعليمية. ابدأ من كوكب الكلمات والصور، مجموعة الحيوانات متاحة مجانًا.`;
    case 'level1': return `أهلاً يا ${name}! ده كوكب الكلمات والصور. هنا هنتعرف على الحيوانات، ونسمع أسماءها، ونتدرب على نطقها.`;
    case 'dashboard': return `يا ${name}! دي صفحتك. هنا تقدر تتابع أنشطتك وتقدمك في التعلم. استمر!`;
    case 'progress': return `يا ${name}! تعالى نشوف تقدمك في التعلم والأنشطة اللي اتدربت عليها. برافو عليك!`;
    default: return null;
  }
}

// Only this private response reaches the client; personalized voice never enters
// the general audio cache or storage. The route checks scope/body and ownership first.
export async function synthesizeRaedGreeting({ page, childName, consumeQuota, tts }) {
  const text = raedGreetingText(page, childName);
  if (!text) throw new Error('Unsupported Raed greeting page');
  if (!await consumeQuota()) return null;
  const audio = await tts(text, { slow: false });
  if (!Buffer.isBuffer(audio) || audio.length === 0) throw new Error('Greeting audio unavailable');
  return { success: true, audioUrl: `data:audio/mpeg;base64,${audio.toString('base64')}`, cached: false };
}
