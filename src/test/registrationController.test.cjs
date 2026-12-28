const assert = require('node:assert/strict');

let savedUsers = [];

// Pretend User model: saves only to an array, never MongoDB.
class UserStub {
    constructor(data) {
        Object.assign(this, data);
        this._id = 'test-user-id';
    }

    static async findOne() {
        return null;
    }

    async save() {
        savedUsers.push(this);
    }
}

// Pretend database roles, including admin.
const RoleStub = {
    async findOne({ name }) {
        const roles = ['admin', 'nurse', 'caretaker', 'doctor'];

        return roles.includes(name)
            ? { _id: `${name}-role-id`, name }
            : null;
    }
};

const replacements = {
    '../models/User': UserStub,
    '../models/Role': RoleStub,
    '../models/otp': {},
    '../utils/mailer': {
        sendPasswordResetEmail: async () => { },
        sendPinCodeVerificationEmail: async () => { }
    }
};

const originalModules = new Map();

for (const [path, replacement] of Object.entries(replacements)) {
    const resolved = require.resolve(path);

    originalModules.set(resolved, require.cache[resolved]);

    require.cache[resolved] = {
        id: resolved,
        filename: resolved,
        loaded: true,
        exports: replacement
    };
}

const controllerPath = require.resolve('../controllers/userController');
const originalController = require.cache[controllerPath];

delete require.cache[controllerPath];

let registerUser;
try {
    ({ registerUser } = require('../controllers/userController'));
} finally {
    for (const [path, original] of originalModules) {
        if (original) {
            require.cache[path] = original;
        } else {
            delete require.cache[path];
        }
    }

    if (originalController) {
        require.cache[controllerPath] = originalController;
    } else {
        delete require.cache[controllerPath];
    }
}

function makeResponse() {
    return {
        statusCode: 200,
        body: null,

        status(code) {
            this.statusCode = code;
            return this;
        },

        json(body) {
            this.body = body;
            return this;
        }
    };
}

const validRequest = {
    fullname: 'Controller Test',
    email: 'controller-test@example.com',
    password: 'Password123!',
    role: 'nurse'
};

describe('registration controller security', function () {
    let previousSecret;

    beforeEach(() => {
        savedUsers = [];
        previousSecret = process.env.JWT_SECRET;
        process.env.JWT_SECRET = 'registration-controller-test-secret';
    });

    afterEach(() => {
        if (previousSecret === undefined) {
            delete process.env.JWT_SECRET;
        } else {
            process.env.JWT_SECRET = previousSecret;
        }
    });

    it('controller rejects administrator registration without saving', async () => {
        const res = makeResponse();

        await registerUser({
            body: { ...validRequest, role: 'admin' }
        }, res);

        assert.equal(res.statusCode, 400);
        assert.equal(savedUsers.length, 0);
        assert.equal(res.body.token, undefined);
    });

    it('controller saves the caretaker role when role is omitted', async () => {
        const body = { ...validRequest };
        delete body.role;

        const res = makeResponse();
        await registerUser({ body }, res);

        assert.equal(res.statusCode, 201);
        assert.equal(savedUsers.length, 1);
        assert.equal(savedUsers[0].role, 'caretaker-role-id');
        assert.equal(res.body.user.role, 'caretaker');
    });

    it('controller registers a nurse and keeps approval pending', async () => {
        const res = makeResponse();

        await registerUser({ body: { ...validRequest } }, res);

        assert.equal(res.statusCode, 201);
        assert.equal(res.body.message, 'User registered successfully');
        assert.equal(res.body.user.email, validRequest.email);
        assert.equal(res.body.user.role, 'nurse');

        assert.equal(savedUsers.length, 1);
        assert.equal(savedUsers[0].role, 'nurse-role-id');
        assert.equal(savedUsers[0].approvalStatus, 'pending');
        assert.equal(savedUsers[0].approvedBy, null);
        assert.equal(savedUsers[0].approvedAt, null);

        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(
            res.body.token,
            process.env.JWT_SECRET
        );

        assert.equal(decoded._id, savedUsers[0]._id);
        assert.equal(decoded.email, validRequest.email);
    });

    for (const role of ['caretaker', 'doctor']) {
        it(`controller registers an allowed ${role}`, async () => {
            const res = makeResponse();

            await registerUser({
                body: { ...validRequest, role }
            }, res);

            assert.equal(res.statusCode, 201);
            assert.equal(res.body.message, 'User registered successfully');
            assert.equal(res.body.user.role, role);

            assert.equal(savedUsers.length, 1);
            assert.equal(savedUsers[0].role, `${role}-role-id`);

            const jwt = require('jsonwebtoken');
            const decoded = jwt.verify(
                res.body.token,
                process.env.JWT_SECRET
            );

            assert.equal(decoded._id, savedUsers[0]._id);
            assert.equal(decoded.email, validRequest.email);
        });
    }

    it('controller normalises the requested role', async () => {
        const res = makeResponse();

        await registerUser({
            body: { ...validRequest, role: ' Nurse ' }
        }, res);

        assert.equal(res.statusCode, 201);
        assert.equal(res.body.user.role, 'nurse');
        assert.equal(savedUsers.length, 1);
        assert.equal(savedUsers[0].role, 'nurse-role-id');
    });

    it('controller rejects an unknown role without saving', async () => {
        const res = makeResponse();

        await registerUser({
            body: { ...validRequest, role: 'unknown' }
        }, res);

        assert.equal(res.statusCode, 400);
        assert.equal(savedUsers.length, 0);
        assert.equal(res.body.token, undefined);
    });

    it('controller rejects an allowed role missing from the database', async () => {
        const originalFindOne = RoleStub.findOne;

        // Pretend MongoDB cannot find the requested role.
        RoleStub.findOne = async () => null;

        try {
            const res = makeResponse();

            await registerUser({
                body: { ...validRequest, role: 'nurse' }
            }, res);

            assert.equal(res.statusCode, 500);
            assert.equal(
                res.body.error,
                'Role is not set up on the server'
            );
            assert.equal(savedUsers.length, 0);
            assert.equal(res.body.token, undefined);
        } finally {
            // Restore the stub, even if an assertion fails.
            RoleStub.findOne = originalFindOne;
        }
    });

    it('controller ignores forged approval fields and internal role IDs', async () => {
        const res = makeResponse();

        await registerUser({
            body: {
                ...validRequest,
                approvalStatus: 'approved',
                approvedBy: '507f1f77bcf86cd799439011',
                approvedAt: '2026-11-29T00:00:00Z',
                roleId: '507f1f77bcf86cd799439012'
            }
        }, res);

        assert.equal(res.statusCode, 201);
        assert.equal(savedUsers.length, 1);

        const savedUser = savedUsers[0];

        assert.equal(savedUser.approvalStatus, 'pending');
        assert.equal(savedUser.approvedBy, null);
        assert.equal(savedUser.approvedAt, null);

        assert.equal(savedUser.role, 'nurse-role-id');
        assert.equal(savedUser.roleId, undefined);
    });
});
