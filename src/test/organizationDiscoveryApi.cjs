const assert = require('node:assert/strict');
const chai = require('chai');
const chaiHttp = require('chai-http');
const express = require('express');
const Organization = require('../models/Organization');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { authHeader, createUser, seedRoles } = require('./helpers/fixtures.cjs');

chai.use(chaiHttp);
const app = express();
app.use('/api/v1/orgs', require('../routes/orgRoutes'));

describe('GET /api/v1/orgs/mine', function () {
  this.timeout(15000);
  let administrator;
  let unaffiliatedAdmin;
  let nurse;
  let owned;
  let staffed;

  before(async () => {
    await connectTestDb();
    await clearTestDb();
    const roles = await seedRoles(['admin', 'nurse']);
    const account = (name, role) => createUser({
      fullname: name,
      email: name + '@guardian.test',
      role,
      approvalStatus: 'approved',
    });
    [administrator, unaffiliatedAdmin, nurse] = await Promise.all([
      account('org-picker-admin', roles.admin),
      account('org-picker-unaffiliated', roles.admin),
      account('org-picker-nurse', roles.nurse),
    ]);
    [owned, staffed] = await Organization.create([
      { name: 'Synthetic owned organisation', createdBy: administrator._id, staff: [administrator._id] },
      { name: 'Synthetic staffed organisation', staff: [administrator._id, nurse._id] },
      { name: 'Synthetic unrelated organisation' },
    ]);
  });

  after(disconnectTestDb);

  const list = (user) => {
    const request = chai.request(app).get('/api/v1/orgs/mine');
    return user ? request.set('Authorization', authHeader(user)) : request;
  };

  it('requires authentication', async () => {
    const response = await list();
    assert.equal(response.status, 401);
    assert.equal(Object.hasOwn(response.body, 'orgs'), false);
  });

  it('denies access to staff with a non-administrator role', async () => {
    const response = await list(nurse);
    assert.equal(response.status, 403);
    assert.equal(Object.hasOwn(response.body, 'orgs'), false);
  });

  it('returns owned and staffed organisations once each and excludes unrelated organisations', async () => {
    const response = await list(administrator);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.orgs.map(org => org._id).sort(), [owned.id, staffed.id].sort());
  });

  it('returns an empty organisation list for an administrator without membership', async () => {
    const response = await list(unaffiliatedAdmin);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { orgs: [] });
  });
});
