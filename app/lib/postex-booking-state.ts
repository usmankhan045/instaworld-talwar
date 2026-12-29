export type PostExOrderResponse = {
  orderRefNumber?: string;
  trackingNumber?: string;
  transactionStatus?: string;
  trackingResponse?: PostExOrderResponse;
};

export function normalizePostExOrder(entry: PostExOrderResponse): PostExOrderResponse {
  const trackingResponse = entry.trackingResponse;
  return {
    orderRefNumber: entry.orderRefNumber || trackingResponse?.orderRefNumber,
    trackingNumber: trackingResponse?.trackingNumber || entry.trackingNumber,
    transactionStatus: trackingResponse?.transactionStatus || entry.transactionStatus,
  };
}

export function matchesPostExReference(reference: string, baseReference: string) {
  if (reference === baseReference) return true;
  const suffix = reference.match(/-R\d+$/)?.[0];
  return Boolean(suffix && reference === `${baseReference.slice(0, 200 - suffix.length)}${suffix}`);
}

export function nextPostExReference(baseReference: string, previousReferences: string[]) {
  if (previousReferences.length === 0) return baseReference;
  const previousAttempt = previousReferences.reduce((highest, reference) => {
    if (reference === baseReference) return highest;
    const match = reference.match(/-R(\d+)$/);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 1);
  const suffix = `-R${previousAttempt + 1}`;
  return `${baseReference.slice(0, 200 - suffix.length)}${suffix}`;
}
