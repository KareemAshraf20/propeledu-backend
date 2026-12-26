// Access and text validation must happen before invoking this helper.
// Only a cache miss reserves a generation. Personalized greetings never use it.
export async function resolveTtsCache({ getCached, free, consumeQuota }) {
  const cached = await getCached();
  if (cached) return { cached, allowed: true };
  return { cached: null, allowed: !free || await consumeQuota() };
}
