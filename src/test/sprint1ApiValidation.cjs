process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'guardian-sprint1-local-test-only';

const chai = require('chai');
const chaiHttp = require('chai-http');
const jwt = require('jsonwebtoken');

const createTestApp = require('./helpers/testApp.cjs');
const {
  connectTestDb,
  clearTestDb,
  disconnectTestDb
} = require('./helpers/db.cjs');

const {
  seedRoles,
  createUser,
  DEFAULT_PASSWORD
} = require('./helpers/fixtures.cjs');

const User = require('../models/User');

chai.use(chaiHttp);

const { expect } = chai;
const app = createTestApp();

describe('Sprint 1 - Backend API Validation', function () {
  this.timeout(60000);

  let roles;

  before(connectTestDb);

  beforeEach(async () => {
    await clearTestDb();
    roles = await seedRoles();
  });

  after(disconnectTestDb);

  function registrationPayload() {
    return {
      fullname: 'API Test User',
      email: 'api-test@example.com',
      password: DEFAULT_PASSWORD,
      role: 'nurse'
    };
  }

  async function createTestUser() {
    return createUser({
      fullname: 'API Login User',
      email: 'api-login@example.com',
      password: DEFAULT_PASSWORD,
      role: roles.nurse,
      approvalStatus: 'approved'
    });
  }

  // Registration input validation

  const registrationCases = [
    {
      id: 'API-01',
      name: 'rejects registration without email',
      field: 'email'
    },
    {
      id: 'API-02',
      name: 'rejects registration without password',
      field: 'password'
    },
    {
      id: 'API-03',
      name: 'rejects registration without fullname',
      field: 'fullname'
    },
    {
      id: 'API-04',
      name: 'rejects invalid email format',
      field: 'email',
      value: 'invalid-email'
    },
    {
      id: 'API-05',
      name: 'rejects a short password',
      field: 'password',
      value: '123'
    }
  ];

  registrationCases.forEach(test => {
    it(`${test.id}: ${test.name}`, async () => {
      const payload = registrationPayload();

      if (test.value === undefined) {
        delete payload[test.field];
      } else {
        payload[test.field] = test.value;
      }

      const res = await chai
        .request(app)
        .post('/api/v1/auth/register')
        .send(payload);

      expect(res).to.have.status(400);
      expect(res.body).not.to.have.property('token');
      expect(await User.countDocuments()).to.equal(0);
    });
  });

  // Login input validation

  it('API-06: rejects login without email', async () => {
    const res = await chai
      .request(app)
      .post('/api/v1/auth/login')
      .send({ password: DEFAULT_PASSWORD });

    expect(res).to.have.status(400);
    expect(res.body).not.to.have.property('token');
  });

  it('API-07: rejects login without password', async () => {
    const user = await createTestUser();

    const res = await chai
      .request(app)
      .post('/api/v1/auth/login')
      .send({ email: user.email });

    expect(res).to.have.status(400);
    expect(res.body).not.to.have.property('token');
  });

  it('API-08: rejects an empty login request', async () => {
    const res = await chai
      .request(app)
      .post('/api/v1/auth/login')
      .send({});

    expect(res).to.have.status(400);
    expect(res.body).not.to.have.property('token');
  });

  it('API-09: rejects an invalid password data type', async () => {
    const user = await createTestUser();

    const res = await chai
      .request(app)
      .post('/api/v1/auth/login')
      .send({
        email: user.email,
        password: 123456
      });

    expect(res).to.have.status(400);
    expect(res.body).not.to.have.property('token');
  });

  // Sensitive data protection

  it('API-10: does not expose password fields in login response', async () => {
    const user = await createTestUser();

    const res = await chai
      .request(app)
      .post('/api/v1/auth/login')
      .send({
        email: user.email,
        password: DEFAULT_PASSWORD
      });

    expect(res).to.have.status(200);
    expect(res.body.token).to.be.a('string');
    expect(res.body.user).not.to.have.property('password');
    expect(res.body.user).not.to.have.property('password_hash');
    expect(res.body).not.to.have.property('password_hash');
  });

  // Authentication and token validation

  it('API-11: rejects protected API access without a token', async () => {
    const res = await chai
      .request(app)
      .get('/api/v1/auth/');

    expect(res.status).to.be.oneOf([401, 403]);
  });

  it('API-12: rejects protected API access with an invalid token', async () => {
    const res = await chai
      .request(app)
      .get('/api/v1/auth/')
      .set('Authorization', 'Bearer invalid-test-token');

    expect(res).to.have.status(400);
    expect(res.body.message).to.equal('Invalid token.');
  });

  it('API-13: rejects an expired authentication token', async () => {
    const user = await createTestUser();

    const token = jwt.sign(
      {
        _id: user._id,
        email: user.email
      },
      process.env.JWT_SECRET,
      { expiresIn: -60 }
    );

    const res = await chai
      .request(app)
      .get('/api/v1/auth/')
      .set('Authorization', `Bearer ${token}`);

    expect(res).to.have.status(401);
  });

  it('API-14: rejects an incorrect authorization scheme', async () => {
    const res = await chai
      .request(app)
      .get('/api/v1/auth/')
      .set('Authorization', 'Basic test-token');

    expect(res).to.have.status(401);
  });

  it('API-15: rejects an empty bearer token', async () => {
    const res = await chai
      .request(app)
      .get('/api/v1/auth/')
      .set('Authorization', 'Bearer ');

    expect(res).to.have.status(401);
  });

  it('API-16: rejects a token signed with an incorrect secret', async () => {
    const user = await createTestUser();

    const token = jwt.sign(
      {
        _id: user._id,
        email: user.email
      },
      'incorrect-local-test-secret',
      { expiresIn: '1h' }
    );

    const res = await chai
      .request(app)
      .get('/api/v1/auth/')
      .set('Authorization', `Bearer ${token}`);

    expect(res).to.have.status(400);
    expect(res.body.message).to.equal('Invalid token.');
  });
});