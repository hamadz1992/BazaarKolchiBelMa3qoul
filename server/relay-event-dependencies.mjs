function valueId(value) {
  if (value == null) return '';
  const id = String(value).trim();
  return id && id !== 'undefined' && id !== 'null' ? id : '';
}
function key(type, id) {
  const value = valueId(id);
  return value ? `${type}:${value}` : '';
}

export function relayEventDependencyGraph(event) {
  const entityType = String(event?.entity_type || '');
  const eventType = String(event?.event_type || '');
  const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};
  const dependencies = new Set();
  let identityKey = '';
  let unknown = false;
  const addDependency = (type, id) => {
    const dependency = key(type, id);
    if (dependency) dependencies.add(dependency);
  };

  if (entityType === 'product') {
    identityKey = key('product', payload.product?.id || event?.entity_id);
  } else if (entityType === 'customer') {
    identityKey = key('customer', payload.customer?.id || event?.entity_id);
  } else if (entityType === 'supplier') {
    identityKey = key('supplier', payload.supplier?.id || event?.entity_id);
  } else if (entityType === 'sale') {
    identityKey = key('sale', payload.sale?.id || event?.entity_id);
    addDependency('customer', payload.sale?.customer_id || payload.sale?.customerId);
    for (const item of Array.isArray(payload.items) ? payload.items : []) {
      if (item?.itemType === 'direct_amount' || item?.item_type === 'direct_amount' ||
          item?.isDirectAmount === true) continue;
      addDependency('product', item?.productId || item?.product_id);
    }
  } else if (entityType === 'return') {
    identityKey = key('return', payload.return?.id || event?.entity_id);
    addDependency('sale', payload.saleId || payload.return?.sale_id || payload.return?.saleId);
  } else if (entityType === 'customer_payment') {
    identityKey = key('customer_payment', payload.payment?.id || event?.entity_id);
    addDependency('customer', payload.customerId || payload.customer_id);
  } else if (entityType === 'supplier_debt' || entityType === 'supplier_payment') {
    const row = payload.debt || payload.payment || payload;
    identityKey = key(entityType, row.id || event?.entity_id);
    addDependency('supplier', payload.supplierId || row.supplier_id || row.supplierId);
  } else if (entityType === 'inventory_adjustment') {
    identityKey = key('inventory_adjustment', event?.entity_id || payload.id);
    addDependency('product', payload.productId || payload.product_id);
  } else if (entityType === 'favorite') {
    identityKey = key('favorite', payload.productId || payload.product_id || event?.entity_id);
    addDependency('product', payload.productId || payload.product_id || event?.entity_id);
  } else if (entityType === 'expense') {
    identityKey = key('expense', payload.expense?.id || event?.entity_id);
  } else if (entityType === 'settings') {
    const section = eventType.includes('settings.store') ? 'store'
      : eventType.includes('settings.stagnant') ? 'stagnant'
      : eventType.includes('settings.zakat') ? 'zakat' : '';
    identityKey = section ? key('settings', section) : '';
  } else {
    unknown = true;
  }

  if (!identityKey && !unknown) unknown = true;
  return {
    identityKey,
    dependencyKeys: [...dependencies],
    keys: [...new Set([identityKey, ...dependencies].filter(Boolean))],
    unknown
  };
}

function resolverFor(event, dependencyKey) {
  const entityType = String(event?.entity_type || '');
  const eventType = String(event?.event_type || '');
  const graph = relayEventDependencyGraph(event);
  const resolverTypes = {
    product: { eventType: 'product.created', prefix: 'product:' },
    customer: { eventType: 'customer.created', prefix: 'customer:' },
    supplier: { eventType: 'supplier.created', prefix: 'supplier:' }
  };
  const candidate = resolverTypes[entityType];
  if (!candidate || eventType !== candidate.eventType ||
      graph.identityKey !== dependencyKey || !dependencyKey.startsWith(candidate.prefix)) return null;
  return { entityType, id: dependencyKey.slice(candidate.prefix.length) };
}

export function getRelayEventDependencyBlockers(event, priorUnresolvedEvents) {
  const candidate = relayEventDependencyGraph(event);
  const blockers = [];
  for (const prior of Array.isArray(priorUnresolvedEvents) ? priorUnresolvedEvents : []) {
    const priorGraph = relayEventDependencyGraph(prior);
    const sequence = Number(prior.sequence);
    if (priorGraph.unknown || candidate.unknown) {
      blockers.push({ sequence, key: 'unknown', resolvable: false, reason: 'unknown_dependency_graph' });
      continue;
    }
    const intersections = candidate.keys.filter(item => priorGraph.keys.includes(item));
    if (!intersections.length) continue;

    // A later create may supply a missing aggregate explicitly referenced by
    // the failed event. It is the only out-of-order operation we allow.
    const resolvers = intersections.map(item =>
      priorGraph.dependencyKeys.includes(item) ? resolverFor(event, item) : null
    ).filter(Boolean);
    if (intersections.length === 1 && resolvers.length === 1) {
      blockers.push({
        sequence, key: intersections[0], resolvable: true,
        resolverEntityType: resolvers[0].entityType, id: resolvers[0].id
      });
      continue;
    }
    blockers.push({ sequence, key: intersections[0], resolvable: false, reason: 'shared_aggregate_dependency' });
  }
  return blockers;
}
