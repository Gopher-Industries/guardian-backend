const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const mongoose = require('mongoose');
const Subscription = require('../src/models/Subscription');
const Invoice = require('../src/models/SubscriptionInvoice');
const Payment = require('../src/models/SubscriptionPayment');

const id = () => new mongoose.Types.ObjectId();
const organization = id();
const subscriptionData = {
  organization, planName: '  Synthetic plan  ', billingCycle: 'monthly',
  amountCents: 0, startDate: '2026-12-08', endDate: '2027-01-08'
};
const invoiceData = {
  organization, subscription: id(), invoiceNumber: '  SYN-001  ',
  description: '  Synthetic invoice  ', amountCents: 0,
  issueDate: '2026-12-08', dueDate: '2026-12-08'
};
const paymentData = {
  organization, invoice: id(), amountCents: 1, paymentDate: '2026-12-08',
  paymentMethod: '  synthetic  ', transactionReference: '  SYN-REF  '
};

function rejected(Model, data, fields) {
  for (const [field, values] of Object.entries(fields)) {
    for (const value of values) {
      test(Model.modelName + ' rejects ' + field + ' = ' + String(value), () => {
        const error = new Model({ ...data, [field]: value }).validateSync();
        assert.ok(error?.errors[field], 'Expected a validation error for ' + field);
      });
    }
  }
}

function metadata(Model, data, references, indexes) {
  test(Model.modelName + ' initializes timestamps and declares references and indexes', () => {
    const doc = new Model(data);
    doc.initializeTimestamps();
    assert.ok(doc.created_at instanceof Date);
    assert.ok(doc.updated_at instanceof Date);
    for (const [field, modelName] of Object.entries(references)) {
      assert.equal(Model.schema.path(field).options.ref, modelName);
    }
    assert.deepEqual(Model.schema.indexes().map(([keys, options]) =>
      [Object.entries(keys), Boolean(options.unique)]), indexes.map(([keys, unique]) =>
      [Object.entries(keys), unique]));
  });
}

for (const [Model, data] of [
  [Subscription, subscriptionData], [Invoice, invoiceData], [Payment, paymentData]
]) {
  test(Model.modelName + ' normalizes currency on creation and reassignment', () => {
    for (const currency of ['aud', 'AUD', ' aud ']) {
      const doc = new Model({ ...data, currency });
      assert.equal(doc.validateSync(), undefined);
      assert.equal(doc.toObject().currency, 'AUD');
      doc.currency = ' nZd ';
      assert.equal(doc.validateSync(), undefined);
      assert.equal(doc.toObject().currency, 'NZD');
    }
  });
}

const invalidAmounts = [undefined, null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, true, '100'];

test('Subscription accepts zero and applies defaults and trimming', () => {
  const doc = new Subscription(subscriptionData);
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.planName, 'Synthetic plan');
  assert.equal(doc.currency, 'AUD');
  assert.equal(doc.status, 'pending');
  assert.equal(doc.autoRenew, false);
});
for (const status of ['active', 'pending', 'cancelled', 'expired']) {
  test('Subscription accepts yearly, maximum safe integer and ' + status, () => {
    assert.equal(new Subscription({
      ...subscriptionData, status, billingCycle: 'yearly', amountCents: Number.MAX_SAFE_INTEGER
    }).validateSync(), undefined);
  });
}
rejected(Subscription, subscriptionData, {
  organization: [undefined, 'invalid'],
  planName: [undefined, '   ', 'x'.repeat(101)],
  billingCycle: [undefined, 'weekly'],
  amountCents: invalidAmounts,
  status: ['unknown'],
  startDate: [undefined, 'invalid'],
  endDate: [undefined, 'invalid', subscriptionData.startDate, '2026-12-07']
});
test('Subscription revalidates date order after startDate changes', () => {
  const doc = new Subscription(subscriptionData);
  doc.startDate = doc.endDate;
  assert.ok(doc.validateSync()?.errors.endDate);
});
metadata(Subscription, subscriptionData, { organization: 'Organization' }, [
  [{ organization: 1, status: 1 }, false]
]);

test('Invoice accepts zero and same-day due date and applies defaults and trimming', () => {
  const doc = new Invoice(invoiceData);
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.status, 'draft');
  assert.equal(doc.currency, 'AUD');
  assert.equal(doc.invoiceNumber, 'SYN-001');
  assert.equal(doc.description, 'Synthetic invoice');
});
for (const status of ['draft', 'pending', 'paid', 'overdue', 'cancelled']) {
  test('Invoice accepts ' + status + ' and maximum safe amount', () => {
    const doc = new Invoice({
      ...invoiceData, status, amountCents: Number.MAX_SAFE_INTEGER,
      paidDate: status === 'paid' ? invoiceData.issueDate : undefined
    });
    assert.equal(doc.validateSync(), undefined);
  });
}
rejected(Invoice, invoiceData, {
  organization: [undefined, 'invalid'],
  subscription: [undefined, 'invalid'],
  invoiceNumber: [undefined, '   '],
  amountCents: invalidAmounts,
  currency: [null, '   '],
  issueDate: [undefined, 'invalid'],
  dueDate: [undefined, 'invalid', '2026-12-07'],
  status: [null, 'unknown'],
  paidDate: ['invalid', '2026-12-09']
});
rejected(Invoice, { ...invoiceData, status: 'paid' }, {
  paidDate: [undefined, null, '2026-12-07']
});
test('Invoice accepts paid dates after the due date', () => {
  assert.equal(new Invoice({
    ...invoiceData, status: 'paid', paidDate: '2026-12-09'
  }).validateSync(), undefined);
});
metadata(Invoice, invoiceData, { organization: 'Organization', subscription: 'Subscription' }, [
  [{ organization: 1, invoiceNumber: 1 }, true],
  [{ organization: 1, issueDate: -1 }, false],
  [{ organization: 1, status: 1, dueDate: 1 }, false]
]);

test('Payment accepts one cent, applies defaults and retains only defined fields', () => {
  const doc = new Payment({ ...paymentData, cardNumber: 'synthetic', cvv: 'synthetic' });
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.status, 'pending');
  assert.equal(doc.currency, 'AUD');
  assert.equal(doc.paymentMethod, 'synthetic');
  assert.equal(doc.transactionReference, 'SYN-REF');
  assert.equal(doc.get('cardNumber'), undefined);
  assert.equal(doc.get('cvv'), undefined);
});
for (const status of ['pending', 'completed', 'failed', 'refunded']) {
  test('Payment accepts ' + status + ' and maximum safe amount', () => {
    assert.equal(new Payment({
      ...paymentData, status, amountCents: Number.MAX_SAFE_INTEGER
    }).validateSync(), undefined);
  });
}
rejected(Payment, paymentData, {
  organization: [undefined, 'invalid'],
  invoice: [undefined, 'invalid'],
  amountCents: [...invalidAmounts, 0],
  currency: [null, '   '],
  paymentDate: [undefined, 'invalid'],
  paymentMethod: [undefined, '   '],
  transactionReference: [undefined, '   '],
  status: [null, 'unknown']
});
metadata(Payment, paymentData, { organization: 'Organization', invoice: 'SubscriptionInvoice' }, [
  [{ organization: 1, transactionReference: 1 }, true],
  [{ organization: 1, paymentDate: -1 }, false],
  [{ organization: 1, invoice: 1, paymentDate: -1 }, false]
]);

test('MongoDB enforces organization-scoped uniqueness', async (t) => {
  const uri = process.env.MONGODB_URI || '';
  assert.ok(/^mongodb:\/\/(?:[^/?]*@)?mongo(?::\d+)?\//.test(uri), 'Expected isolated mongo service URI');
  const databaseName = 'guardian_subscription_verify_' + randomUUID().replaceAll('-', '');
  const connection = mongoose.createConnection(uri, {
    dbName: databaseName, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000
  });
  try {
    try {
      await connection.asPromise();
    } catch (error) {
      assert.fail('Isolated MongoDB connection failed (' + error.name + ')');
    }
    for (const [Model, data, field] of [
      [Invoice, invoiceData, 'invoiceNumber'],
      [Payment, paymentData, 'transactionReference']
    ]) {
      const BoundModel = connection.model(Model.modelName, Model.schema);
      await t.test(Model.modelName + ' has the unique compound index in MongoDB', async () => {
        await BoundModel.createIndexes();
        const indexes = await BoundModel.collection.indexes();
        assert.ok(indexes.some(index => index.unique && index.key.organization === 1 && index.key[field] === 1));
      });
      await t.test(Model.modelName + ' saves timestamps and MongoDB rejects a same-organization duplicate', async () => {
        const saved = await BoundModel.create(data);
        assert.ok(saved.created_at instanceof Date && saved.updated_at instanceof Date);
        assert.equal(new BoundModel(data).validateSync(), undefined);
        await assert.rejects(BoundModel.create(data), { code: 11000 });
      });
      await t.test(Model.modelName + ' allows the same identifier in a different organization', async () => {
        await BoundModel.create({ ...data, organization: id() });
        assert.equal(await BoundModel.countDocuments(), 2);
      });
    }
  } finally {
    try {
      if (connection.readyState === 1) {
        assert.equal(connection.name, databaseName);
        await connection.dropDatabase();
        t.diagnostic('Temporary verification database removed');
      }
    } finally {
      await connection.close();
    }
  }
});
