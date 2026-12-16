process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');

const createTestApp = require('./helpers/testApp.cjs');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { seedRoles, createUser, authHeader } = require('./helpers/fixtures.cjs');
const User = require('../models/User');

chai.use(chaiHttp);
const { expect } = chai;
const app = createTestApp();

// PUT /api/v1/caretaker/profile must only let a caretaker change a few
// personal details on their own account, never another user's account and
// never fields like role, email, password or approval status.
describe('caretaker profile update', function () {
  this.timeout(15000);

  let roles;
  let caretaker;
  let otherCaretaker;
  let nurse;

  before(connectTestDb);
  after(disconnectTestDb);

  beforeEach(async () => {
    await clearTestDb();
    roles = await seedRoles();
    caretaker = await createUser({
      fullname: 'Casey Carer',
      email: 'casey@test.local',
      role: roles.caretaker,
      approvalStatus: 'approved',
    });
    otherCaretaker = await createUser({
      fullname: 'Robin Carer',
      email: 'robin@test.local',
      role: roles.caretaker,
      approvalStatus: 'pending',
    });
    nurse = await createUser({
      fullname: 'Nina Nurse',
      email: 'nina@test.local',
      role: roles.nurse,
      approvalStatus: 'approved',
    });
  });

  const update = (user, body) => {
    const req = chai.request(app).put('/api/v1/caretaker/profile');
    if (user) req.set('Authorization', authHeader(user));
    return req.send(body);
  };

  const reload = (user) => User.findById(user._id).lean();

  it('lets a caretaker update their own personal details', async () => {
    const res = await update(caretaker, {
      fullname: '  Casey Updated  ',
      phone: '0400 000 000',
      dateOfBirth: '1990-05-17',
    });

    expect(res).to.have.status(200);
    expect(res.body.profile.fullname).to.equal('Casey Updated');
    expect(res.body.profile.phone).to.equal('0400 000 000');
    expect(res.body.profile).to.not.have.property('password_hash');

    const saved = await reload(caretaker);
    expect(saved.fullname).to.equal('Casey Updated');
    expect(saved.phone).to.equal('0400 000 000');
    expect(new Date(saved.dateOfBirth).toISOString().slice(0, 10)).to.equal('1990-05-17');
  });

  it('still accepts caretakerId when it is the caller\'s own ID', async () => {
    const res = await update(caretaker, { caretakerId: String(caretaker._id), fullname: 'Casey Again' });

    expect(res).to.have.status(200);
    expect((await reload(caretaker)).fullname).to.equal('Casey Again');
  });

  it('refuses to update another user\'s profile', async () => {
    const before = await reload(otherCaretaker);

    const res = await update(caretaker, { caretakerId: String(otherCaretaker._id), fullname: 'Changed' });

    expect(res).to.have.status(403);
    const after = await reload(otherCaretaker);
    expect(after.fullname).to.equal(before.fullname);
    expect(after.updated_at.getTime()).to.equal(before.updated_at.getTime());
  });

  it('refuses a caretakerId that is not a plain ID', async () => {
    const res = await update(caretaker, { caretakerId: { $ne: null }, fullname: 'Changed' });

    expect(res).to.have.status(403);
    expect((await reload(caretaker)).fullname).to.equal('Casey Carer');
  });

  it('refuses account fields and changes nothing', async () => {
    const before = await reload(caretaker);

    const res = await update(caretaker, {
      fullname: 'Casey Admin',
      role: String(roles.admin),
      email: 'attacker@test.local',
      password_hash: 'not-a-real-hash',
      approvalStatus: 'approved',
      organization: String(nurse._id),
      assignedPatients: [],
      taxFileNumber: '123',
    });

    expect(res).to.have.status(400);
    expect(res.body.fields).to.have.members([
      'role',
      'email',
      'password_hash',
      'approvalStatus',
      'organization',
      'assignedPatients',
      'taxFileNumber',
    ]);

    const after = await reload(caretaker);
    expect(after.fullname).to.equal(before.fullname);
    expect(String(after.role)).to.equal(String(roles.caretaker));
    expect(after.email).to.equal(before.email);
    expect(after.password_hash).to.equal(before.password_hash);
  });

  it('refuses values that are not plain text', async () => {
    const res = await update(caretaker, { fullname: { $gt: '' } });

    expect(res).to.have.status(400);
    expect((await reload(caretaker)).fullname).to.equal('Casey Carer');
  });

  it('refuses an invalid date, an empty name and an empty update', async () => {
    expect(await update(caretaker, { dateOfBirth: 'not a date' })).to.have.status(400);
    expect(await update(caretaker, { dateOfBirth: 19900517 })).to.have.status(400);
    expect(await update(caretaker, { fullname: '   ' })).to.have.status(400);
    expect(await update(caretaker, {})).to.have.status(400);

    expect((await reload(caretaker)).fullname).to.equal('Casey Carer');
  });

  it('is only for caretakers', async () => {
    const res = await update(nurse, { fullname: 'Nina Changed' });

    expect(res).to.have.status(403);
    expect((await reload(nurse)).fullname).to.equal('Nina Nurse');
  });

  it('needs a login', async () => {
    const res = await update(null, { caretakerId: String(caretaker._id), fullname: 'Changed' });

    expect(res).to.have.status(401);
    expect((await reload(caretaker)).fullname).to.equal('Casey Carer');
  });
});
