const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    registerSchema
} = require('../middleware/validationMiddleware');

const validRegistration = {
    fullname: 'Registration Test',
    email: 'registration-test@example.com',
    password: 'Password123!',
    role: 'nurse'
};

for (const role of ['nurse', 'caretaker', 'doctor']) {
    test(`registration accepts the ${role} role`, () => {
        const { error, value } = registerSchema.validate({
            ...validRegistration,
            role
        });

        assert.equal(error, undefined);
        assert.equal(value.role, role);
    });
}

test('registration defaults an omitted role to caretaker', () => {
    const request = { ...validRegistration };
    delete request.role;

    const { error, value } = registerSchema.validate(request);

    assert.equal(error, undefined);
    assert.equal(value.role, 'caretaker');
});

test('registration rejects an administrator role', () => {
    const { error } = registerSchema.validate({
        ...validRegistration,
        role: 'admin'
    });

    assert.ok(error, 'Public registration should reject admin');
});

test('registration rejects an unknown role', () => {
    const { error } = registerSchema.validate({
        ...validRegistration,
        role: 'unknown'
    });

    assert.ok(error, 'Public registration should reject unknown roles');
});

test('registration normalises spaces and capital letters', () => {
    const { error, value } = registerSchema.validate({
        ...validRegistration,
        role: ' Nurse '
    });

    assert.equal(error, undefined);
    assert.equal(value.role, 'nurse');
});

for (const [field, value] of Object.entries({
    approvalStatus: 'approved',
    approvedBy: '507f1f77bcf86cd799439011',
    approvedAt: '2026-11-29T00:00:00Z',
    roleId: '507f1f77bcf86cd799439012'
})) {
    test(`registration rejects client-supplied ${field}`, () => {
        const { error } = registerSchema.validate({
            ...validRegistration,
            [field]: value
        });

        assert.ok(error, `${field} must not be accepted`);
        assert.equal(error.details[0].path[0], field);
    });
}

test('registration rejects an internal ID supplied as the role', () => {
    const { error } = registerSchema.validate({
        ...validRegistration,
        role: '507f1f77bcf86cd799439012'
    });

    assert.ok(error, 'Registration must accept role names, not IDs');
    assert.equal(error.details[0].path[0], 'role');
});