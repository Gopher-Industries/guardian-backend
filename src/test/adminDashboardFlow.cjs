process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gmproject';

const chai = require('chai');
const chaiHttp = require('chai-http');

const createTestApp = require('./helpers/testApp.cjs');
const { connectTestDb, clearTestDb, disconnectTestDb } = require('./helpers/db.cjs');
const { createDashboardFixture, authHeader } = require('./helpers/fixtures.cjs');

chai.use(chaiHttp);
const { expect } = chai;
const app = createTestApp();

describe('admin dashboard flow', function () {
  this.timeout(15000);

  before(connectTestDb);
  beforeEach(clearTestDb);
  after(disconnectTestDb);

  it('returns the correct dashboard counts and task completion rate for admin users', async () => {
    const fixture = await createDashboardFixture({ withOrganization: true });

    const res = await chai
      .request(app)
      .get('/api/v1/admin/dashboard-summary')
      .set('Authorization', authHeader(fixture.admin));

    expect(res).to.have.status(200);
    expect(res.body).to.include({
      totalPatients: 2,
      totalActivePatients: 1,
      totalTasks: 2,
      completedTasks: 1,
      pendingTasks: 1,
      taskCompletionRate: 50,
    });
    expect(res.body.totalStaff ?? res.body.staff?.total).to.equal(3);
  });

  it('updates dashboard counts after a patient is soft deleted', async () => {
    const fixture = await createDashboardFixture({ withOrganization: true });

    const deleteRes = await chai
      .request(app)
      .delete(`/api/v1/admin/patients/${fixture.activePatient._id}`)
      .query({ orgId: String(fixture.organization._id) })
      .set('Authorization', authHeader(fixture.admin));

    expect(deleteRes).to.have.status(200);

    const summaryRes = await chai
      .request(app)
      .get('/api/v1/admin/dashboard-summary')
      .set('Authorization', authHeader(fixture.admin));

    expect(summaryRes).to.have.status(200);
    expect(summaryRes.body).to.include({
      totalPatients: 2,
      totalActivePatients: 0,
      totalTasks: 0,
      completedTasks: 0,
      taskCompletionRate: 0,
    });
  });
});
