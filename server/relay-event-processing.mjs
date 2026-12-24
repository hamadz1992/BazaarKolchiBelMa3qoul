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
  let locallyApplied = 0;
  let deferred = 0;
  let lastSequence = 0;
  let firstGap = null;

  for (const event of events) {
    const sequence = Number(event?.sequence);
    if (String(event?.store_id || '') !== String(storeId)) {
      firstGap ||= {
        sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null,
        stage: 'validation',
        code: 'RELAY_STORE_MISMATCH',
        message: 'Cloud relay returned an event for a different store; refusing to apply or acknowledge it.'
      };
      break;
    }
    if (!Number.isSafeInteger(sequence) || sequence <= 0) {
      firstGap ||= {
        sequence: null, stage: 'validation', code: 'RELAY_INVALID_SEQUENCE',
        message: 'Cloud relay event has an invalid sequence; refusing to apply or acknowledge it.'
      };
      break;
    }

    try {
      const outcome = await applyEvent(event);
      if (outcome?.deferred === true) {
        deferred++;
        firstGap ||= {
          sequence, stage: 'dependency', code: outcome.code || 'RELAY_DEPENDENCY_DEFERRED',
          message: String(outcome.message || 'Relay event is waiting for a prerequisite event.').slice(0, 240)
        };
        continue;
      }
      locallyApplied++;
    } catch (error) {
      const code = error?.code || null;
      if (code !== 'RELAY_RETRY_DEFERRED' && code !== 'RELAY_DEPENDENCY_DEFERRED') {
        await recordFailure(event, error);
      } else {
        deferred++;
      }
      firstGap ||= {
        sequence, stage: 'apply', code,
        message: String(error?.message || error || 'Unknown relay event failure').slice(0, 240)
      };
      continue;
    }

    // Once any sequence is unresolved, later events may be applied locally
    // when independent, but the contiguous cloud acknowledgement must stop.
    if (firstGap) continue;
    try {
      const acknowledgement = await acknowledgeEvent(sequence);
      if (acknowledgement?.skipped) {
        throw new Error('Cloud relay acknowledgement was skipped.');
      }
    } catch (error) {
      firstGap ||= {
        sequence, stage: 'acknowledgement', code: error?.code || null,
        message: String(error?.message || error || 'Unknown relay acknowledgement failure').slice(0, 240)
      };
      continue;
    }

    applied++;
    lastSequence = sequence;
  }

  return { applied, locallyApplied, deferred, lastSequence, blocked: firstGap };
}
