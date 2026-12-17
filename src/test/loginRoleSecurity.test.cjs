const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PASSWORD = 'Password123!';
const ROLE_ID = '507f1f77bcf86cd799439011';

let user;
let roleRecord;
let saveCalls;
let tokenCalls;

const UserStub = {
    async findOne() {
        return user;
    }
};

const RoleStub = {
    async findOne() {
        return roleRecord;
    }
};

const JwtStub = {
    sign(...args) {
        tokenCalls += 1;
        return jwt.sign(...args);
    }
};

const replacements = {
    '../models/User': UserStub,
    '../models/Role': RoleStub,
    '../models/otp': {},
    '../utils/mailer': {
        sendPasswordResetEmail: async () => { },
        sendPinCodeVerificationEmail: async () => { }
    },
    jsonwebtoken: JwtStub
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

let login;

try {
    ({ login } = require('../controllers/userController'));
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

const loginRequest = {
    body: {
        email: 'login-test@example.com',
        password: PASSWORD
    }
};

const ROLE_ERROR =
    'Your account has a missing or invalid role. Please contact an administrator.';

function assertRejectedRole(res) {
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, ROLE_ERROR);
    assert.equal(res.body.token, undefined);
    assert.equal(tokenCalls, 0);
    assert.equal(saveCalls, 0);
}

describe('login role security', function () {
    let previousSecret;

    beforeEach(() => {
        previousSecret = process.env.JWT_SECRET;
        process.env.JWT_SECRET = 'login-role-test-secret';
    });

    afterEach(() => {
        if (previousSecret === undefined) {
            delete process.env.JWT_SECRET;
        } else {
            process.env.JWT_SECRET = previousSecret;
        }
    });

    beforeEach(() => {
        saveCalls = 0;
        tokenCalls = 0;

        user = {
            _id: '507f1f77bcf86cd799439012',
            fullname: 'Login Test',
            email: 'login-test@example.com',
            password_hash: bcrypt.hashSync(PASSWORD, 4),
            role: ROLE_ID,
            failedLoginAttempts: 0,
            lastPasswordChange: new Date(),

            async save() {
                saveCalls += 1;
            }
        };

        roleRecord = {
            _id: ROLE_ID,
            name: 'nurse'
        };
    });

    it('login rejects an account without a role', async () => {
        delete user.role;

        const res = makeResponse();
        await login(loginRequest, res);

        assertRejectedRole(res);
    });

    it('login rejects an invalid role ID', async () => {
        user.role = 'not-a-valid-id';

        const res = makeResponse();
        await login(loginRequest, res);

        assertRejectedRole(res);
    });

    it('login rejects a role missing from the database', async () => {
        roleRecord = null;

        const res = makeResponse();
        await login(loginRequest, res);

        assertRejectedRole(res);
    });

    for (const role of ['nurse', 'caretaker', 'doctor', 'admin']) {
        it(`login succeeds for a valid ${role}`, async () => {
            roleRecord.name = role;

            const res = makeResponse();
            await login(loginRequest, res);

            assert.equal(res.statusCode, 200);
            assert.equal(res.body.user.role, role);
            assert.equal(
                res.body.user.twoFactorRequired,
                role !== 'nurse'
            );

            assert.equal(saveCalls, 1);
            assert.equal(tokenCalls, 1);

            const decoded = jwt.verify(
                res.body.token,
                process.env.JWT_SECRET
            );

            assert.equal(decoded._id, user._id);
            assert.equal(decoded.email, user.email);
        });
    }

    for (const [description, name] of [
        ['missing', undefined],
        ['blank', '   '],
        ['non-text', 123]
    ]) {
        it(`login rejects a role with a ${description} name`, async () => {
            roleRecord.name = name;

            const res = makeResponse();
            await login(loginRequest, res);

            assertRejectedRole(res);
        });
    }});
