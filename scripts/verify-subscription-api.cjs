const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const Organization = require('../src/models/Organization');
const User = require('../src/models/User');
const Role = require('../src/models/Role');
const Subscription = require('../src/models/Subscription');
const Invoice = require('../src/models/SubscriptionInvoice');
const Payment = require('../src/models/SubscriptionPayment');

const root = '/api/v1/subscriptions';
const dbName = 'guardian_subscription_api_' + randomUUID().replaceAll('-', '');
const jwtSecret = randomUUID();
const id = () => new mongoose.Types.ObjectId();
const issueDate = '2026-12-01';
const dueDate = '2026-12-20';
const fixture = {};
let server;
let address;

function token(user, claims = {}, expiresIn = '1h') {
  return jwt.sign({ _id: String(user._id), email: user.email, ...claims }, jwtSecret, { expiresIn });
}

async function request(path, options = {}) {
  const { auth = 'Bearer ' + token(fixture.admin), method = 'GET', body } = options;
  const response = await fetch(address + path, {
    method,
    headers: { ...(auth && { Authorization: auth }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body)
  });
  const text = await response.text();
  return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
    cache: response.headers.get('cache-control') };
}

before(async () => {
  const uri = process.env.MONGODB_URI || '';
  assert.ok(/^mongodb:\/\/(?:[^/?]*@)?mongo(?::\d+)?\//.test(uri), 'Expected isolated MongoDB service');
  process.env.JWT_SECRET = jwtSecret;
  try {
    mongoose.set('strictQuery', false);
    await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false,
      serverSelectionTimeoutMS: 5000 });
  } catch (error) {
    assert.fail('Isolated MongoDB connection failed (' + error.name + ')');
  }

  const [adminRole, nurseRole] = await Role.create([{ name: 'admin' }, { name: 'nurse' }]);
  async function user(name, role = adminRole, extra = {}) {
    return User.create({ fullname: name, email: name + '@example.test', password_hash: 'synthetic-password',
      role: role._id, approvalStatus: 'approved', ...extra });
  }
  fixture.admin = await user('admin');
  fixture.other = await user('other');
  fixture.nurse = await user('nurse', nurseRole);
  fixture.deactivated = await user('deactivated', adminRole, { approvalStatus: 'deactivated' });
  fixture.pending = await user('pending', adminRole, { approvalStatus: 'pending' });
  fixture.unlinked = await user('unlinked');
  fixture.multi = await user('multi');
  fixture.emptyAdmin = await user('empty');
  fixture.org = await Organization.create({ name: 'Synthetic A', createdBy: fixture.admin._id,
    staff: [fixture.multi._id, fixture.nurse._id, fixture.deactivated._id, fixture.pending._id] });
  fixture.otherOrg = await Organization.create({ name: 'Synthetic B', createdBy: fixture.other._id,
    staff: [fixture.multi._id] });
  fixture.inactive = await Organization.create({ name: 'Synthetic inactive', createdBy: fixture.admin._id, active: false });
  fixture.empty = await Organization.create({ name: 'Synthetic empty' });
  await User.updateOne({ _id: fixture.emptyAdmin._id }, { organization: fixture.empty._id });

  async function subscription(organization, extra = {}) {
    return Subscription.create({ organization, planName: 'Synthetic plan', amountCents: 1001,
      startDate: '2026-12-01', endDate: '2027-01-01', billingCycle: 'monthly', ...extra });
  }
  fixture.subscription = await subscription(fixture.org._id, { status: 'active' });
  fixture.otherSubscription = await subscription(fixture.otherOrg._id);
  fixture.usdSubscription = await subscription(fixture.org._id, { currency: 'USD', billingCycle: 'yearly' });
  let number = 0;
  async function invoice(status, amountCents, extra = {}) {
    return Invoice.create({ organization: fixture.org._id, subscription: fixture.subscription._id,
      invoiceNumber: 'SYN-' + (++number), description: 'Synthetic invoice', status, amountCents, issueDate, dueDate,
      ...(status === 'paid' && { paidDate: '2026-12-05' }), ...extra });
  }
  fixture.paid = await invoice('paid', 1001);
  fixture.pendingInvoice = await invoice('pending', 500);
  fixture.overdue = await invoice('overdue', 300);
  fixture.cancelled = await invoice('cancelled', 9000);
  await invoice('draft', 5000);
  await invoice('paid', 725, { subscription: fixture.usdSubscription._id, currency: 'USD' });
  fixture.otherInvoice = await invoice('paid', 9000, {
    organization: fixture.otherOrg._id, subscription: fixture.otherSubscription._id
  });
  fixture.crossInvoice = await invoice('paid', 9100, { subscription: fixture.otherSubscription._id });
  fixture.orphanInvoice = await invoice('paid', 9200, { subscription: id() });
  fixture.currencyInvoice = await invoice('paid', 9300, { currency: 'USD' });

  let reference = 0;
  async function payment(invoice, status, amountCents, extra = {}) {
    return Payment.create({
      organization: fixture.org._id, invoice: invoice._id, amountCents, status,
      paymentDate: '2026-12-07', paymentMethod: 'synthetic method',
      transactionReference: 'synthetic-private-' + (++reference), ...extra
    });
  }
  fixture.settled = await payment(fixture.pendingInvoice, 'completed', 123);
  await payment(fixture.pendingInvoice, 'failed', 200);
  await payment(fixture.pendingInvoice, 'refunded', 100);
  await payment(fixture.overdue, 'completed', 900);
  await payment(fixture.otherInvoice, 'completed', 800);
  await payment(fixture.crossInvoice, 'completed', 850);
  await payment(fixture.pendingInvoice, 'completed', 875, { currency: 'USD' });
  await payment(fixture.pendingInvoice, 'completed', 880, { organization: fixture.otherOrg._id });
  await payment(fixture.cancelled, 'completed', 9000);
  await Payment.collection.updateOne({ _id: fixture.settled._id }, {
    $set: { privateMarker: 'synthetic-private-field', updated_at: new Date('2026-12-10') }
  });

  const app = express();
  app.use(express.json());
  app.use(root, require('../src/routes/subscriptionRoutes'));
  app.use('/api/v1/billing', require('../src/routes/billingRoutes'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  address = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  try {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    try {
      if (mongoose.connection.readyState === 1) {
        assert.equal(mongoose.connection.name, dbName);
        await mongoose.connection.dropDatabase();
        console.log('Temporary subscription API verification database removed');
      }
    } finally {
      await mongoose.disconnect();
    }
  }
});

test('approved administrator receives scoped list and details', async () => {
  const list = await request(root);
  assert.equal(list.status, 200);
  assert.equal(list.cache, 'no-store');
  assert.equal(list.body.pagination.total, 2);
  const detail = await request(root + '/' + fixture.subscription._id);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.id, String(fixture.subscription._id));
  const invoice = await request(root + '/invoices/' + fixture.paid._id);
  assert.equal(invoice.status, 200);
  assert.equal(invoice.body.paidDate, '2026-12-05T00:00:00.000Z');
});

test('missing credentials return 401', async () => {
  assert.equal((await request(root, { auth: null })).status, 401);
});
test('malformed bearer header returns 401', async () => {
  assert.equal((await request(root, { auth: 'Bearer value trailing' })).status, 401);
});
test('malformed JWT returns the existing verifier 400', async () => {
  assert.equal((await request(root, { auth: 'Bearer not-a-jwt' })).status, 400);
});
test('expired credentials return 401', async () => {
  assert.equal((await request(root, { auth: 'Bearer ' + token(fixture.admin, {}, -10) })).status, 401);
});
test('password-reset token shape and invalid JWT subject return 401', async () => {
  const reset = jwt.sign({ _id: String(fixture.admin._id) }, jwtSecret, { expiresIn: '15m' });
  assert.equal((await request(root, { auth: 'Bearer ' + reset })).status, 401);
  assert.equal((await request(root, { auth: 'Bearer ' + token(fixture.admin, { _id: 'bad' }) })).status, 401);
});
test('non-administrator is blocked despite organisation membership', async () => {
  assert.equal((await request(root, { auth: 'Bearer ' + token(fixture.nurse) })).status, 403);
});
test('database role overrides stale admin and stale nurse claims', async () => {
  assert.equal((await request(root, { auth: 'Bearer ' + token(fixture.nurse, { role: 'admin' }) })).status, 403);
  assert.equal((await request(root, { auth: 'Bearer ' + token(fixture.admin, { role: 'nurse' }) })).status, 200);
});
test('unapproved, deactivated and unlinked administrators are denied', async () => {
  for (const user of [fixture.pending, fixture.deactivated, fixture.unlinked]) {
    assert.equal((await request(root, { auth: 'Bearer ' + token(user) })).status, 403);
  }
});
test('inactive, unrelated and unknown organisations share the same denial', async () => {
  for (const orgId of [fixture.inactive._id, fixture.otherOrg._id, id()]) {
    assert.deepEqual(await request(root + '?orgId=' + orgId), {
      status: 403, body: { message: 'Subscription access denied' }, cache: 'no-store'
    });
  }
});
test('multi-organisation administrators must select an authorised organisation', async () => {
  const auth = 'Bearer ' + token(fixture.multi);
  assert.equal((await request(root, { auth })).status, 400);
  const response = await request(root + '?orgId=' + fixture.otherOrg._id, { auth });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.map(row => row.id), [String(fixture.otherSubscription._id)]);
});
test('cross-organisation and missing records have identical 404 responses', async () => {
  for (const [base, foreign] of [[root, fixture.otherSubscription], [root + '/invoices', fixture.otherInvoice]]) {
    const missing = await request(base + '/' + id());
    assert.equal(missing.status, 404);
    assert.deepEqual(await request(base + '/' + foreign._id), missing);
  }
});
test('malformed, repeat and operator-shaped identifiers are rejected safely', async () => {
  for (const path of ['/bad', '/%FF', '/invoices/not-an-id', '?orgId=bad', '?orgId[$ne]=x',
    '?orgId=' + fixture.org._id + '&orgId=' + fixture.org._id, '/payments?invoiceId=bad']) {
    assert.equal((await request(root + path)).status, 400, path);
  }
});
test('approved direct members get empty lists and zero stats in an empty organisation', async () => {
  const auth = 'Bearer ' + token(fixture.emptyAdmin);
  for (const path of ['', '/invoices', '/payments']) {
    assert.deepEqual((await request(root + path, { auth })).body,
      { data: [], pagination: { page: 1, limit: 20, total: 0 } });
  }
  assert.deepEqual((await request(root + '/stats', { auth })).body,
    { totalInvoices: 0, paidInvoices: 0, pendingInvoices: 0, byCurrency: [] });
});
test('pagination returns stable pages, defaults and an empty out-of-range page', async () => {
  const first = await request(root + '/invoices?page=1&limit=2');
  const second = await request(root + '/invoices?page=2&limit=2');
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(first.body.pagination, { page: 1, limit: 2, total: 6 });
  assert.equal(second.body.data.length, 2);
  assert.equal(new Set([...first.body.data, ...second.body.data].map(row => row.id)).size, 4);
  assert.deepEqual((await request(root + '/invoices?page=1000&limit=100')).body.data, []);
});
test('invalid pagination, unknown filters and repeated values return 400', async () => {
  for (const query of ['page=0', 'page=1001', 'page=1.5', 'limit=-1', 'limit=101', 'limit=3&limit=4',
    'page=', 'sort=amountCents', 'status[$ne]=x', 'status=paid']) {
    assert.equal((await request(root + '?' + query)).status, 400, query);
  }
});
test('status, cycle and parent filters are validated and scoped', async () => {
  const subscriptions = await request(root + '?status=pending&billingCycle=yearly');
  assert.deepEqual(subscriptions.body.data.map(row => row.id), [String(fixture.usdSubscription._id)]);
  const invoices = await request(root + '/invoices?status=paid&subscriptionId=' + fixture.subscription._id);
  assert.deepEqual(invoices.body.data.map(row => row.id), [String(fixture.paid._id)]);
  const payments = await request(root + '/payments?status=completed&invoiceId=' + fixture.pendingInvoice._id);
  assert.deepEqual(payments.body.data.map(row => row.id), [String(fixture.settled._id)]);
  assert.deepEqual((await request(root + '/payments?invoiceId=' + fixture.otherInvoice._id)).body.data, []);
  assert.deepEqual((await request(root + '/invoices?subscriptionId=' + fixture.otherSubscription._id)).body.data, []);
  assert.equal((await request(root + '/payments?status=paid')).status, 400);
});
test('invoice details hide inconsistent and missing parents or mismatched currencies', async () => {
  for (const record of [fixture.crossInvoice, fixture.orphanInvoice, fixture.currencyInvoice]) {
    assert.equal((await request(root + '/invoices/' + record._id)).status, 404);
  }
});
test('responses expose only allowlisted fields and actual payment dates', async () => {
  const [subscription, invoice, payments] = await Promise.all([
    request(root + '/' + fixture.subscription._id),
    request(root + '/invoices/' + fixture.paid._id), request(root + '/payments')
  ]);
  assert.deepEqual(Object.keys(subscription.body).sort(),
    ['id', 'planName', 'billingCycle', 'amountCents', 'currency', 'status', 'startDate', 'endDate', 'autoRenew'].sort());
  assert.deepEqual(Object.keys(invoice.body).sort(),
    ['id', 'subscriptionId', 'invoiceNumber', 'description', 'amountCents', 'currency', 'issueDate', 'dueDate', 'status', 'paidDate'].sort());
  assert.equal(payments.body.pagination.total, 5);
  const payment = payments.body.data.find(row => row.id === String(fixture.settled._id));
  assert.deepEqual(Object.keys(payment).sort(),
    ['id', 'invoiceId', 'invoiceNumber', 'description', 'amountCents', 'currency', 'paymentDate', 'paymentMethod', 'status'].sort());
  assert.equal(payment.paymentDate, '2026-12-07T00:00:00.000Z');
});
test('statistics separate gross paid revenue from outstanding balances by currency', async () => {
  const response = await request(root + '/stats');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    totalInvoices: 6, paidInvoices: 2, pendingInvoices: 1, byCurrency: [
      { currency: 'AUD', totalInvoices: 5, paidInvoices: 1, pendingInvoices: 1,
        paidRevenueCents: 1001, pendingBalanceCents: 377, overdueBalanceCents: 0, outstandingBalanceCents: 377 },
      { currency: 'USD', totalInvoices: 1, paidInvoices: 1, pendingInvoices: 0,
        paidRevenueCents: 725, pendingBalanceCents: 0, overdueBalanceCents: 0, outstandingBalanceCents: 0 }
    ]
  });
});
test('no invoice or payment mutation route is mounted', async () => {
  for (const path of ['/invoices', '/payments', '/invoices/' + fixture.paid._id]) {
    assert.equal((await request(root + path, { method: 'POST', body: {} })).status, 404);
  }
});
test('existing patient billing create, detail and list remain separate', async () => {
  const created = await request('/api/v1/billing', {
    method: 'POST', body: { patientId: id(), service_rendered: 'Synthetic visit', payee_name: 'Synthetic clinic',
      payer_name: 'Synthetic patient', amount_owed: 200, gst: 20, payment_status: 'sent' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.total, 220);
  const retrieved = await request('/api/v1/billing/' + created.body._id);
  assert.equal(retrieved.status, 200);
  assert.equal(retrieved.body.service_rendered, 'Synthetic visit');
  const list = await request('/api/v1/billing');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map(row => row._id), [created.body._id]);
  assert.equal((await request(root + '/invoices/' + created.body._id)).status, 404);
});
test('generated Swagger includes all seven documented read-only endpoints and schemas', () => {
  const { buildSwaggerSpec } = require('../src/config/swagger');
  const spec = buildSwaggerSpec();
  const paths = Object.entries(spec.paths).filter(([path]) => path === root || path.startsWith(root + '/'));
  assert.deepEqual(paths.map(([path]) => path).sort(), ['', '/invoices', '/invoices/{id}', '/payments', '/stats', '/organizations', '/{id}']
    .map(path => root + path).sort());
  for (const [path, operations] of paths) {
    assert.deepEqual(Object.keys(operations), ['get']);
    const { security, parameters, responses } = operations.get;
    assert.deepEqual(security, [{ bearerAuth: [] }]);
    if (!path.endsWith('/organizations')) assert.ok(parameters.some(param => param.$ref === '#/components/parameters/SubscriptionOrg'));
    const schema = responses['200'].content['application/json'].schema.$ref.split('/').pop();
    assert.ok(spec.components.schemas[schema]?.required.length);
    for (const status of [400, 401, 403, 429, 500, ...(path.endsWith('{id}') ? [404] : [])]) {
      assert.ok(responses[status], path + ' missing ' + status);
    }
  }
});

test('invalid signature returns a generic error', async () => {
  const invalid = jwt.sign({ _id: String(fixture.admin._id), email: fixture.admin.email }, randomUUID(),
    { expiresIn: '1h' });
  const response = await request(root, { auth: 'Bearer ' + invalid });
  assert.equal(response.status, 400);
  assert.deepEqual(response.body, { message: 'Invalid token.' });
});

test('statistics retain exact cents at the safe integer boundary and reject overflow', async () => {
  const organization = fixture.empty._id;
  const auth = 'Bearer ' + token(fixture.emptyAdmin);
  const subscription = await Subscription.create({ organization, planName: 'Precision check', amountCents: 0,
    startDate: issueDate, endDate: dueDate, billingCycle: 'monthly' });
  const data = { organization, subscription: subscription._id, issueDate, dueDate, status: 'paid', paidDate: issueDate };
  await Invoice.create({ ...data, invoiceNumber: 'SYN-MAX', amountCents: Number.MAX_SAFE_INTEGER });
  const exact = await request(root + '/stats', { auth });
  assert.equal(exact.status, 200);
  assert.equal(exact.body.byCurrency[0].paidRevenueCents, Number.MAX_SAFE_INTEGER);

  await Invoice.create({ ...data, invoiceNumber: 'SYN-OVERFLOW', amountCents: 1 });
  const overflow = await request(root + '/stats', { auth });
  assert.equal(overflow.status, 500);
  assert.deepEqual(overflow.body, { message: 'Unable to retrieve subscription billing data' });
});

test('discovery includes owner and direct organisations and omits inactive and unrelated organisations', async () => {
  await User.updateOne({ _id: fixture.admin._id }, { organization: fixture.empty._id });
  const result = await request(root + '/organizations');
  assert.equal(result.status, 200);
  assert.equal(result.cache, 'no-store');
  assert.deepEqual(result.body, { data: [fixture.org, fixture.empty].map(org => ({ id: String(org._id), name: org.name })) });
  assert.equal((await request(root + '?orgId=' + fixture.empty._id)).status, 200);
});

test('discovery includes multiple staff memberships plus a direct link', async () => {
  await User.updateOne({ _id: fixture.multi._id }, { organization: fixture.empty._id });
  const auth = 'Bearer ' + token(fixture.multi);
  const result = await request(root + '/organizations', { auth });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.map(org => org.id), [fixture.org, fixture.otherOrg, fixture.empty].map(org => String(org._id)));
});

test('discovery supports direct-only and no membership and omits an inactive direct link', async () => {
  for (const [user, expected] of [[fixture.emptyAdmin, [String(fixture.empty._id)]], [fixture.unlinked, []]]) {
    const result = await request(root + '/organizations', { auth: 'Bearer ' + token(user) });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.data.map(org => org.id), expected);
  }
  await User.updateOne({ _id: fixture.emptyAdmin._id }, { organization: fixture.inactive._id });
  const inactive = await request(root + '/organizations', { auth: 'Bearer ' + token(fixture.emptyAdmin) });
  assert.equal(inactive.status, 200);
  assert.deepEqual(inactive.body.data, []);
});

test('discovery denies anonymous, unapproved and stale-role access and scope overrides', async () => {
  assert.equal((await request(root + '/organizations', { auth: null })).status, 401);
  for (const user of [fixture.nurse, fixture.pending, fixture.deactivated]) {
    const result = await request(root + '/organizations', { auth: 'Bearer ' + token(user, { role: 'admin' }) });
    assert.equal(result.status, 403);
  }
  assert.equal((await request(root + '/organizations?orgId=' + fixture.otherOrg._id)).status, 400);
});
