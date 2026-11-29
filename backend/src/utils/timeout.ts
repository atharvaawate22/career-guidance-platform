/**
 * Outbound-call time limits, in one place so they are easy to find and tune.
 * Each is a ceiling on how long a request handler can be held up by a third
 * party; every caller already treats a failure as non-fatal (fallback, defer,
 * or fail-open), so hitting a limit degrades the feature rather than the route.
 */
export const OUTBOUND_TIMEOUTS_MS = {
  /** Gemini grounded-answer generation (chatbot). */
  gemini: 10_000,
  /** Supabase Edge Function that embeds a chatbot query for RAG. */
  embed: 5_000,
  /** WhatsApp Cloud API (Graph) message send. */
  whatsappSend: 10_000,
  /** DNS MX / A lookup used to validate booking email domains. */
  dnsLookup: 3_000,
  /** Google Calendar event insert (Meet link creation). */
  calendarInsert: 20_000,
} as const;

/**
 * Race `promise` against a timer, and always clear the timer once the race is
 * settled, so a fast success doesn't leave a pending timeout (and its closure)
 * alive for the full duration. Rejects with `makeError()` on timeout. The
 * underlying operation is not cancelled; pass an AbortSignal to it as well
 * where the API supports one.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  makeError: () => Error,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(makeError()), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
