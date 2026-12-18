const mongoose = require('mongoose');
const Subscription = require('../models/Subscription');
const Invoice = require('../models/SubscriptionInvoice');
const Payment = require('../models/SubscriptionPayment');

const subscriptionFields = {
  id: '$_id', planName: 1, billingCycle: 1, amountCents: 1,
  currency: 1, status: 1, startDate: 1, endDate: 1, autoRenew: 1, _id: 0
};
const invoiceFields = {
  id: '$_id', subscriptionId: '$subscription', invoiceNumber: 1, description: 1,
  amountCents: 1, currency: 1, issueDate: 1, dueDate: 1, status: 1,
  paidDate: { $ifNull: ['$paidDate', null] }, _id: 0
};
const paymentFields = {
  id: '$_id', invoiceId: '$invoice', invoiceNumber: '$linkedInvoice.invoiceNumber',
  description: '$linkedInvoice.description', amountCents: 1, currency: 1,
  paymentDate: 1, paymentMethod: 1, status: 1, _id: 0
};

const resources = {
  subscriptions: { model: Subscription, fields: subscriptionFields, date: 'startDate' },
  invoices: { model: Invoice, fields: invoiceFields, date: 'issueDate' },
  payments: { model: Payment, fields: paymentFields, date: 'paymentDate' }
};

function requireScope(organization) {
  if (!(organization instanceof mongoose.Types.ObjectId)) {
    throw new TypeError('Missing subscription organisation scope');
  }
}

function lookupSubscription(organization) {
  return [
    { $lookup: {
      from: Subscription.collection.name,
      let: { subscriptionId: '$subscription', invoiceCurrency: '$currency' },
      pipeline: [
        { $match: { organization, $expr: { $and: [
          { $eq: ['$_id', '$$subscriptionId'] },
          { $eq: ['$currency', '$$invoiceCurrency'] }
        ] } } },
        { $project: { _id: 1 } }
      ],
      as: 'linkedSubscription'
    } },
    { $match: { 'linkedSubscription.0': { $exists: true } } }
  ];
}

function lookupInvoice(organization) {
  return [
    { $lookup: {
      from: Invoice.collection.name,
      let: { invoiceId: '$invoice', paymentCurrency: '$currency' },
      pipeline: [
        { $match: { organization, $expr: { $and: [
          { $eq: ['$_id', '$$invoiceId'] },
          { $eq: ['$currency', '$$paymentCurrency'] }
        ] } } },
        ...lookupSubscription(organization),
        { $project: { _id: 0, invoiceNumber: 1, description: 1 } }
      ],
      as: 'linkedInvoice'
    } },
    { $unwind: '$linkedInvoice' }
  ];
}

function scopedPipeline(organization, resource, match) {
  requireScope(organization);
  const pipeline = [{ $match: { ...match, organization } }];
  if (resource === 'invoices') pipeline.push(...lookupSubscription(organization));
  if (resource === 'payments') pipeline.push(...lookupInvoice(organization));
  return pipeline;
}

async function list(organization, resource, { page, limit, match }) {
  const { model, fields, date } = resources[resource];
  const [result] = await model.aggregate([
    ...scopedPipeline(organization, resource, match),
    { $facet: {
      data: [
        { $sort: { [date]: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $project: fields }
      ],
      count: [{ $count: 'total' }]
    } }
  ]);
  return { data: result.data, pagination: { page, limit, total: result.count[0]?.total || 0 } };
}

async function detail(organization, resource, id) {
  const { model, fields } = resources[resource];
  const [record] = await model.aggregate([
    ...scopedPipeline(organization, resource, { _id: id }),
    { $project: fields }
  ]);
  return record;
}

const cents = { $toDecimal: { $toLong: '$amountCents' } };

function safeCents(value) {
  const number = Number(value.toString());
  if (!Number.isSafeInteger(number)) throw new RangeError('Billing total exceeds safe integer range');
  return number;
}

async function stats(organization) {
  const isPending = { $eq: ['$status', 'pending'] };
  const isOverdue = { $eq: ['$status', 'overdue'] };
  const isPaid = { $eq: ['$status', 'paid'] };
  const rows = await Invoice.aggregate([
    ...scopedPipeline(organization, 'invoices', {}),
    { $lookup: {
      from: Payment.collection.name,
      let: { invoiceId: '$_id', invoiceCurrency: '$currency', invoiceStatus: '$status' },
      pipeline: [
        { $match: { organization, status: 'completed', $expr: { $and: [
          { $eq: ['$invoice', '$$invoiceId'] },
          { $eq: ['$currency', '$$invoiceCurrency'] },
          { $in: ['$$invoiceStatus', ['pending', 'overdue']] }
        ] } } },
        { $group: { _id: null, total: { $sum: cents } } }
      ],
      as: 'settled'
    } },
    { $set: { balance: { $max: [0, { $subtract: [
      cents, { $ifNull: [{ $arrayElemAt: ['$settled.total', 0] }, 0] }
    ] }] } } },
    { $group: {
      _id: '$currency',
      totalInvoices: { $sum: 1 },
      paidInvoices: { $sum: { $cond: [isPaid, 1, 0] } },
      pendingInvoices: { $sum: { $cond: [isPending, 1, 0] } },
      paidRevenueCents: { $sum: { $cond: [isPaid, cents, 0] } },
      pendingBalanceCents: { $sum: { $cond: [isPending, '$balance', 0] } },
      overdueBalanceCents: { $sum: { $cond: [isOverdue, '$balance', 0] } }
    } },
    { $sort: { _id: 1 } }
  ]);

  const byCurrency = rows.map(({ _id, ...row }) => ({
    currency: _id,
    ...row,
    paidRevenueCents: safeCents(row.paidRevenueCents),
    pendingBalanceCents: safeCents(row.pendingBalanceCents),
    overdueBalanceCents: safeCents(row.overdueBalanceCents),
    outstandingBalanceCents: safeCents(BigInt(row.pendingBalanceCents.toString()) +
      BigInt(row.overdueBalanceCents.toString()))
  }));
  return {
    totalInvoices: byCurrency.reduce((total, row) => total + row.totalInvoices, 0),
    paidInvoices: byCurrency.reduce((total, row) => total + row.paidInvoices, 0),
    pendingInvoices: byCurrency.reduce((total, row) => total + row.pendingInvoices, 0),
    byCurrency
  };
}

module.exports = { list, detail, stats };
