
const { expect } = require('chai');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const makeRes = require('./helpers/mockResponse.cjs');

const mailerPath = require.resolve('../utils/mailer');
const controllerPath = require.resolve('../controllers/userController');

describe('OTP Security Regression Tests', function () {
    this.timeout(120000);

    let userController;
    let OTP;
    let mongo;
    let originalMailer;
    let originalController;

    const testEmail = 'otp-user@example.test';
    const otherEmail = 'other-user@example.test';
    const validOtp = '123456';

    before(async function () {
        if (mongoose.connection.readyState !== 0) {
            throw new Error('Expected an independent database connection');
        }

        originalMailer = require.cache[mailerPath];
        originalController = require.cache[controllerPath];

        require.cache[mailerPath] = {
            id: mailerPath,
            filename: mailerPath,
            loaded: true,
            exports: {
                sendEmail: async () => true,
                sendPasswordResetEmail: async () => true,
                sendPinCodeVerificationEmail: async () => true
            }
        };

        mongo = await MongoMemoryServer.create({
            instance: {
                ip: '127.0.0.1',
                dbName: 'guardian_otp_security_test'
            }
        });

        await mongoose.connect(mongo.getUri(), {
            autoIndex: false,
            serverSelectionTimeoutMS: 10000
        });

        delete require.cache[controllerPath];
        userController = require('../controllers/userController');

        OTP = require('../models/otp').OTP;
    });

    beforeEach(async function () {
        await OTP.deleteMany({});
    });

    after(async function () {
        try {
            if (mongo) {
                await mongoose.disconnect();
                await mongo.stop();
            }
        } finally {
            if (originalMailer) {
                require.cache[mailerPath] = originalMailer;
            } else {
                delete require.cache[mailerPath];
            }

            if (originalController) {
                require.cache[controllerPath] = originalController;
            } else {
                delete require.cache[controllerPath];
            }
        }
    });

    async function verifyOtp(body) {
        const res = makeRes();
        await userController.verifyOTP({ body }, res);
        return res;
    }

    async function createOtp(
        email = testEmail,
        otp = validOtp,
        createdAt = new Date()
    ) {
        return OTP.create({
            email,
            otp,
            createdAt
        });
    }

    describe('Input validation', function () {

        it('OTP-03: should reject a missing OTP', async function () {
            const res = await verifyOtp({
                email: testEmail
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-04: should reject a missing email', async function () {
            const res = await verifyOtp({
                otp: validOtp
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-05: should reject an empty OTP', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: ''
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-06: should reject a non-numeric OTP', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: 'abcdef'
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-07A: should reject a short OTP', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: '123'
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-07B: should reject a long OTP', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: '123456789'
            });

            expect(res.statusCode).to.equal(400);
        });
                it('OTP-13: should reject an invalid email format', async function () {
            const res = await verifyOtp({
                email: 'invalid-email',
                otp: validOtp
            });

            expect(res.statusCode).to.equal(400);
            expect(res.body.error).to.equal('Invalid email format');
        });

        it('OTP-14: should reject an email supplied as an object', async function () {
            const res = await verifyOtp({
                email: { value: testEmail },
                otp: validOtp
            });

            expect(res.statusCode).to.equal(400);
            expect(res.body.error).to.equal('Invalid email format');
        });

        it('OTP-15: should reject an OTP supplied as a number', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: 123456
            });

            expect(res.statusCode).to.equal(400);
            expect(res.body.error).to.equal('OTP must be a six-digit string');
        });

        it('OTP-16: should reject an OTP supplied as an object', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: { value: validOtp }
            });

            expect(res.statusCode).to.equal(400);
            expect(res.body.error).to.equal('OTP must be a six-digit string');
        });
    });

    describe('OTP verification and lifecycle', function () {
        it('OTP-17: should verify a valid OTP beginning with zero', async function () {
            const leadingZeroOtp = '012345';
            const record = await createOtp(testEmail, leadingZeroOtp);

            const res = await verifyOtp({
                email: testEmail,
                otp: leadingZeroOtp
            });

            expect(res.statusCode).to.equal(200);

            const remaining = await OTP.findById(record._id);
            expect(remaining).to.equal(null);
        });
        it('OTP-01: should verify and consume a valid OTP', async function () {
            const record = await createOtp();

            const res = await verifyOtp({
                email: testEmail,
                otp: validOtp
            });

            expect(res.statusCode).to.equal(200);

            const remaining = await OTP.findById(record._id);

            expect(remaining).to.equal(null);
        });

        it('OTP-02: should reject an incorrect OTP', async function () {
            await createOtp();

            const res = await verifyOtp({
                email: testEmail,
                otp: '654321'
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-08: should reject an expired OTP', async function () {
            const expiredDate = new Date(
                Date.now() - 6 * 60 * 1000
            );

            await createOtp(
                testEmail,
                validOtp,
                expiredDate
            );

            const res = await verifyOtp({
                email: testEmail,
                otp: validOtp
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-09: should prevent reuse of a verified OTP', async function () {
            await createOtp();

            const first = await verifyOtp({
                email: testEmail,
                otp: validOtp
            });

            expect(first.statusCode).to.equal(200);

            const second = await verifyOtp({
                email: testEmail,
                otp: validOtp
            });

            expect(second.statusCode).to.equal(400);
        });

        it('OTP-10: should reject an OTP belonging to another account', async function () {
            await createOtp(testEmail, validOtp);

            const res = await verifyOtp({
                email: otherEmail,
                otp: validOtp
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-11: should reject verification without an existing OTP record', async function () {
            const res = await verifyOtp({
                email: testEmail,
                otp: validOtp
            });

            expect(res.statusCode).to.equal(400);
        });

        it('OTP-12: should allow only one successful concurrent verification', async function () {
            await createOtp();

            const responses = await Promise.all([
                verifyOtp({
                    email: testEmail,
                    otp: validOtp
                }),
                verifyOtp({
                    email: testEmail,
                    otp: validOtp
                })
            ]);

            const successes = responses.filter(
                response => response.statusCode === 200
            );

            const rejections = responses.filter(
                response => response.statusCode === 400
            );

            expect(successes.length).to.equal(1);
            expect(rejections.length).to.equal(1);
        });
    });
});
