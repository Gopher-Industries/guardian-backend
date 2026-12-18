const mongoose = require('mongoose');
const { isObjectId } = require('../middleware/authorizeSubscription');
const service = require('../services/subscriptionService');

const listFilters = {
  subscriptions: { status: ['active', 'pending', 'cancelled', 'expired'], billingCycle: ['monthly', 'yearly'] },
  invoices: { status: ['draft', 'pending', 'paid', 'overdue', 'cancelled'], subscriptionId: 'subscription' },
  payments: { status: ['pending', 'completed', 'failed', 'refunded'], invoiceId: 'invoice' }
};

function positiveInteger(value, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > max) return null;
  return Number(value);
}

function listOptions(query, filters) {
  const page = positiveInteger(query.page, 1, 1000);
  const limit = positiveInteger(query.limit, 20, 100);
  if (page === null || limit === null) return null;

  const match = {};
  for (const [key, value] of Object.entries(query)) {
    if (['orgId', 'page', 'limit'].includes(key)) continue;
    if (!Object.hasOwn(filters, key)) return null;
    const rule = filters[key];
    if (Array.isArray(rule)) {
      if (!rule.includes(value)) return null;
      match[key] = value;
    } else {
      if (!isObjectId(value)) return null;
      match[rule] = new mongoose.Types.ObjectId(value);
    }
  }
  return { page, limit, match };
}

function handle(action) {
  return async (req, res) => {
    try {
      return await action(req, res);
    } catch {
      return res.status(500).json({ message: 'Unable to retrieve subscription billing data' });
    }
  };
}

function list(resource) {
  return handle(async (req, res) => {
    const options = listOptions(req.query, listFilters[resource]);
    if (!options) return res.status(400).json({ message: 'Invalid pagination or filter' });
    return res.json(await service.list(req.subscriptionOrganization, resource, options));
  });
}

function detail(resource) {
  return handle(async (req, res) => {
    if (!isObjectId(req.params.id) || Object.keys(req.query).some(key => key !== 'orgId')) {
      return res.status(400).json({ message: 'Invalid record identifier or query' });
    }
    const id = new mongoose.Types.ObjectId(req.params.id);
    const record = await service.detail(req.subscriptionOrganization, resource, id);
    if (!record) return res.status(404).json({ message: 'Record not found' });
    return res.json(record);
  });
}

const stats = handle(async (req, res) => {
  if (Object.keys(req.query).some(key => key !== 'orgId')) {
    return res.status(400).json({ message: 'Invalid query' });
  }
  return res.json(await service.stats(req.subscriptionOrganization));
});

module.exports = {
  listSubscriptions: list('subscriptions'),
  getSubscription: detail('subscriptions'),
  listInvoices: list('invoices'),
  getInvoice: detail('invoices'),
  listPayments: list('payments'),
  stats
};
