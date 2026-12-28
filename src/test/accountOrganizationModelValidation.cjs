const assert = require('node:assert/strict');
const { Types } = require('mongoose');

const Organization = require('../models/Organization');
const User = require('../models/User');

describe('Account and organisation model validation', () => {
  const userFields = {
    fullname: 'Synthetic Test User',
    email: 'model-validation@guardian.test',
    password_hash: 'test-only-value',
  };

  it('defaults new users to pending with no approval attribution', () => {
    const user = new User(userFields);

    assert.equal(user.validateSync(), undefined);
    assert.equal(user.approvalStatus, 'pending');
    assert.equal(user.approvedBy, null);
    assert.equal(user.approvedAt, null);
  });

  it('requires the persisted registration identity and password fields', () => {
    const { errors } = new User().validateSync();

    for (const field of ['fullname', 'email', 'password_hash']) {
      assert.equal(errors[field]?.kind, 'required', field);
    }
  });

  it('rejects an unsupported approval status at the model boundary', () => {
    const user = new User({ ...userFields, approvalStatus: 'unknown' });

    assert.equal(user.validateSync()?.errors.approvalStatus?.kind, 'enum');
  });

  it('validates organisation and approval actor references as ObjectIds', () => {
    const user = new User({
      ...userFields,
      organization: 'invalid-id',
      approvedBy: 'invalid-id',
    });

    const { errors } = user.validateSync();
    assert.equal(errors.organization?.name, 'CastError');
    assert.equal(errors.approvedBy?.name, 'CastError');

    const validUser = new User({
      ...userFields,
      organization: new Types.ObjectId(),
      approvedBy: new Types.ObjectId(),
    });
    assert.equal(validUser.validateSync(), undefined);
  });

  it('trims an organisation name and defaults the organisation to active', () => {
    const org = new Organization({ name: '  Synthetic Care Organisation  ' });

    assert.equal(org.validateSync(), undefined);
    assert.equal(org.name, 'Synthetic Care Organisation');
    assert.equal(org.active, true);
  });

  it('rejects a blank organisation name after trimming', () => {
    const org = new Organization({ name: '   ' });

    assert.equal(org.validateSync()?.errors.name?.kind, 'required');
  });

  it('rejects organisation names and descriptions beyond their storage limits', () => {
    const org = new Organization({ name: 'x'.repeat(101), description: 'x'.repeat(1001) });

    const { errors } = org.validateSync();
    assert.equal(errors.name?.kind, 'maxlength');
    assert.equal(errors.description?.kind, 'maxlength');
  });

  it('rejects malformed organisation owner and staff references', () => {
    const org = new Organization({ name: 'Synthetic Care Organisation', createdBy: 'invalid-id' });
    const orgWithInvalidStaff = new Organization({
      name: 'Synthetic Care Organisation',
      staff: ['invalid-id'],
    });

    assert.equal(org.validateSync()?.errors.createdBy?.name, 'CastError');
    assert.equal(orgWithInvalidStaff.validateSync()?.errors['staff.0']?.name, 'CastError');
  });
});
