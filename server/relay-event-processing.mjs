export async function processRelayEventBatch({
  events,
  storeId,
  applyEvent,
  acknowledgeEvent,
  recordFailure
}) {
  if (!Array.isArray(events)) throw new TypeError('Relay events must be an array.');
  if (typeof applyEvent !== 'function' || typeof acknowledgeEvent !== 'function' ||
      typeof recordFailure !== 'function') {
    throw new TypeError('Relay event handlers are required.');
  }

  let applied = 0;
  let lastSequence = 0;
  for (const event of events) {
    const sequence = Number(event?.sequence);
    try {
      if (String(event?.store_id || '') !== String(storeId)) {
        throw new Error('Cloud relay returned an event for a different store; refusing to apply or acknowledge it.');
      }
      if (!Number.isSafeInteger(sequence) || sequence <= 0) {
        throw new Error('Cloud relay event has an invalid sequence; refusing to apply or acknowledge it.');
      }
      await applyEvent(event);
    } catch (error) {
      if (error?.code !== 'RELAY_RETRY_DEFERRED') {
        await recordFailure(event, error);
      }
      return {
        applied,
        lastSequence,
        blocked: {
          sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null,
          stage: 'apply',
          code: error?.code || null,
          message: String(error?.message || error || 'Unknown relay event failure').slice(0, 240)
        }
      };
    }

    try {
      const acknowledgement = await acknowledgeEvent(sequence);
      if (acknowledgement?.skipped) {
        throw new Error('Cloud relay acknowledgement was skipped.');
      }
    } catch (error) {
      return {
        applied,
        lastSequence,
        blocked: {
          sequence,
          stage: 'acknowledgement',
          code: error?.code || null,
          message: String(error?.message || error || 'Unknown relay acknowledgement failure').slice(0, 240)
        }
      };
    }

    applied++;
    lastSequence = sequence;
  }

  return { applied, lastSequence, blocked: null };
}
