import test from 'node:test';
import assert from 'node:assert/strict';
import { processRelayEventBatch } from '../server/relay-event-processing.mjs';

const event = (sequence, overrides = {}) => ({
  store_id: 'store-1', sequence, device_id: 'device-1',
  operation_id: `operation-${sequence}`, entity_type: 'product',
  event_type: 'product.created', payload: {}, ...overrides
});

test('relay event batch applies and acknowledges events in sequence order', async () => {
  const applied = [], acknowledged = [], failures = [];
  const result = await processRelayEventBatch({
    events: [event(1), event(2)], storeId: 'store-1',
    applyEvent: async item => applied.push(item.sequence),
    acknowledgeEvent: async sequence => { acknowledged.push(sequence); return {}; },
    recordFailure: async (item,error) => failures.push([item.sequence,error.message])
  });
  assert.deepEqual(applied, [1,2]);
  assert.deepEqual(acknowledged, [1,2]);
  assert.deepEqual(failures, []);
  assert.deepEqual(result, { applied:2, locallyApplied:2, deferred:0, lastSequence:2, blocked:null });
});

test('a failed event is recorded and blocks later events and acknowledgements', async () => {
  const applied = [], acknowledged = [], failures = [];
  const result = await processRelayEventBatch({
    events: [event(4),event(5)], storeId: 'store-1',
    applyEvent: async item => {
      applied.push(item.sequence);
      if (item.sequence === 4) throw new Error('synthetic apply failure');
    },
    acknowledgeEvent: async sequence => { acknowledged.push(sequence); return {}; },
    recordFailure: async (item,error) => failures.push({sequence:item.sequence,message:error.message})
  });
  assert.deepEqual(applied, [4,5]);
  assert.deepEqual(acknowledged, []);
  assert.deepEqual(failures, [{sequence:4,message:'synthetic apply failure'}]);
  assert.equal(result.blocked.sequence, 4);
  assert.equal(result.blocked.stage, 'apply');
  assert.equal(result.applied, 0);
  assert.equal(result.locallyApplied, 1);
});

test('a deferred retry is not counted as a new failure attempt', async () => {
  let failureWrites = 0, acknowledgements = 0;
  const deferred = Object.assign(new Error('retry later'), {code:'RELAY_RETRY_DEFERRED'});
  const result = await processRelayEventBatch({
    events:[event(8)],storeId:'store-1',
    applyEvent:async()=>{throw deferred;},
    acknowledgeEvent:async()=>{acknowledgements++;return {};},
    recordFailure:async()=>{failureWrites++;}
  });
  assert.equal(failureWrites,0);
  assert.equal(acknowledgements,0);
  assert.equal(result.blocked.code,'RELAY_RETRY_DEFERRED');
});

test('an acknowledgement failure does not mark a successfully applied event as a failed business event', async () => {
  let applied = 0, failureWrites = 0, acknowledgements = 0;
  const result = await processRelayEventBatch({
    events:[event(10),event(11)],storeId:'store-1',
    applyEvent:async()=>{applied++;},
    acknowledgeEvent:async()=>{acknowledgements++;throw new Error('ack unavailable');},
    recordFailure:async()=>{failureWrites++;}
  });
  assert.equal(applied,2);
  assert.equal(acknowledgements,1);
  assert.equal(failureWrites,0);
  assert.equal(result.locallyApplied,2);
  assert.equal(result.blocked.sequence,10);
  assert.equal(result.blocked.stage,'acknowledgement');
});


test('independent events are applied locally after a failed event without acknowledging across the gap', async () => {
  const applied = [], acknowledged = [], failures = [];
  const result = await processRelayEventBatch({
    events: [event(20), event(21), event(22)], storeId: 'store-1',
    applyEvent: async item => {
      applied.push(item.sequence);
      if (item.sequence === 20) throw new Error('missing product');
    },
    acknowledgeEvent: async sequence => { acknowledged.push(sequence); return {}; },
    recordFailure: async (item,error) => failures.push([item.sequence,error.message])
  });
  assert.deepEqual(applied, [20,21,22]);
  assert.deepEqual(acknowledged, []);
  assert.deepEqual(failures, [[20,'missing product']]);
  assert.equal(result.applied, 0);
  assert.equal(result.locallyApplied, 2);
  assert.equal(result.lastSequence, 0);
  assert.equal(result.blocked.sequence, 20);
});

test('dependency-deferred events are not recorded as new failures', async () => {
  let failures = 0, localApplied = 0;
  const result = await processRelayEventBatch({
    events: [event(30), event(31)], storeId: 'store-1',
    applyEvent: async item => {
      if (item.sequence === 30) throw Object.assign(new Error('waiting for sale'), { code: 'RELAY_DEPENDENCY_DEFERRED' });
      localApplied++;
    },
    acknowledgeEvent: async () => { throw new Error('must not acknowledge after gap'); },
    recordFailure: async () => { failures++; }
  });
  assert.equal(failures, 0);
  assert.equal(localApplied, 1);
  assert.equal(result.deferred, 1);
  assert.equal(result.locallyApplied, 1);
  assert.equal(result.blocked.code, 'RELAY_DEPENDENCY_DEFERRED');
});

test('an acknowledgement failure keeps the high-water mark contiguous but still permits later local apply', async () => {
  const locallyApplied = [], acknowledged = [];
  const result = await processRelayEventBatch({
    events: [event(40), event(41)], storeId: 'store-1',
    applyEvent: async item => locallyApplied.push(item.sequence),
    acknowledgeEvent: async sequence => {
      acknowledged.push(sequence);
      throw new Error('ack unavailable');
    },
    recordFailure: async () => assert.fail('ack failure is not a business failure')
  });
  assert.deepEqual(locallyApplied, [40,41]);
  assert.deepEqual(acknowledged, [40]);
  assert.equal(result.applied, 0);
  assert.equal(result.locallyApplied, 2);
  assert.equal(result.lastSequence, 0);
  assert.equal(result.blocked.stage, 'acknowledgement');
});
