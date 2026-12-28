const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Role = require('../models/Role');
const normalizeName = require("../utils/normalizeName");
const { OTP, generateOTP } = require("../models/otp");
const { sendPasswordResetEmail, sendPinCodeVerificationEmail } = require('../utils/mailer');
const Organization = require('../models/Organization');
const { isValidObjectId } = require('mongoose');

// Roles a person may pick when signing up on their own. Admin accounts are
// never created through public registration.
const SELF_REGISTER_ROLES = ['doctor', 'nurse', 'caretaker'];
const DEFAULT_SELF_REGISTER_ROLE = 'caretaker';

// Accounts in these states may not sign in or use role-protected routes.
const BLOCKED_ACCOUNT_STATUSES = ['rejected', 'deactivated'];
exports.BLOCKED_ACCOUNT_STATUSES = BLOCKED_ACCOUNT_STATUSES;

/**
 * @swagger
 * /api/v1/auth/register:
 *   post:
 *     summary: Register a new user
 *     description: Registers a new user with the provided fullname, email, and password.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fullname:
 *                 type: string
 *                 example: John Doe
 *               email:
 *                 type: string
 *                 example: johndoe@example.com
 *               password:
 *                 type: string
 *                 example: Password123
 *               role:
 *                 type: string
 *                 enum: [doctor, nurse, caretaker]
 *                 description: Defaults to caretaker. Admin accounts can't be created through registration.
 *                 example: nurse
 *     responses:
 *       201:
 *         description: User registered successfully.
 *       400:
 *         description: Bad request. Could be due to missing fields, an invalid email/password or a role that can't be chosen.
 */
exports.registerUser = async (req, res) => {
  try {
    const { fullname, email, password, role } = req.body;

    if (!fullname || !email || !password) {
      return res.status(400).json({
        error: 'All fields (fullname, email, password) are required'
      });
    }

    const requestedRole = typeof role === 'string' && role.trim()
      ? role.trim().toLowerCase()
      : DEFAULT_SELF_REGISTER_ROLE;

    if (!SELF_REGISTER_ROLES.includes(requestedRole)) {
      return res.status(400).json({
        error: 'Invalid role. Choose doctor, nurse or caretaker.'
      });
    }

    const userRole = await Role.findOne({ name: requestedRole });

    if (!userRole) {
      return res.status(500).json({
        error: 'Role is not set up on the server'
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!emailRegex.test(email)) {
      return res.status(400).json({
        error: 'Invalid email format.'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        error: 'Password must be at least 6 characters long.'
      });
    }

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      return res.status(400).json({
        error: 'User already exists with this email'
      });
    }

    const newUser = new User({
      fullname: fullname,
      email: email,
      password_hash: password,

      approvalStatus: 'pending',
      approvedBy: null,
      approvedAt: null
    });

    newUser.role = userRole._id;

    await newUser.save();

    const token = jwt.sign(
      { _id: newUser._id, email: newUser.email },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    const userResponse = {
      id: newUser._id,
      fullname: newUser.fullname,
      email: newUser.email,
      role: userRole.name,
    };

    res.status(201).json({
      message: 'User registered successfully',
      user: userResponse,
      token
    });
      } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

exports.approveUser = async (req, res) => {
  const scope = req.approvalScope;
  if (!scope) {
    return res.status(403).json({ error: 'Approval scope is required' });
  }

  try {
    const now = new Date();
    let user;

    await User.db.transaction(async (session) => {
      user = await User.findOneAndUpdate(
        {
          _id: scope.targetId,
          organization: scope.organizationId,
          approvalStatus: 'pending'
        },
        {
          $set: {
            approvalStatus: 'approved',
            approvedBy: scope.approverId,
            approvedAt: now,
            updated_at: now
          }
        },
        {
          new: true, // Return the updated document
          runValidators: true, // Ensure that the update adheres to the schema validation rules
          session,
        }
      ).select('fullname email role approvalStatus approvedBy approvedAt');

      if (!user) return; // Exit the transaction if no user was updated

      const role = await Role.findById(user.role).select('name').session(session).lean();
      
      if (!['nurse', 'caretaker'].includes(role?.name?.toLowerCase())) return;

      const result = await Organization.updateOne(
        {
          _id: scope.organizationId,
          active: { $ne: false },
          $or: [
            { createdBy: scope.approverId },
            { staff: scope.approverId }
          ]
        },
        {
          $addToSet: { staff: user._id },
          $set: { updated_at: now }
        },
        { session }
      );

      if (result.matchedCount === 0) {
        const error = new Error('Approval outside your organisation scope');
        error.status = 403;
        throw error;
      }
    });

    if (!user) {
      const targetInScope = await User.exists({
        _id: scope.targetId,
        organization: scope.organizationId
      })

      return targetInScope
        ? res.status(400).json({ error: 'User is already approved or is not pending' })
        : res.status(404).json({ error: 'User not found in approval scope' });
    }

    return res.status(200).json({
      message: 'User approved successfully',
      user: {
        id: user._id,
        fullname: user.fullname,
        email: user.email,
        approvalStatus: user.approvalStatus,
        approvedBy: user.approvedBy,
        approvedAt: user.approvedAt
      }
    });

  } catch (error) {
    if (error.status === 403) {
      return res.status(403).json({ error: error.message });
    }

    console.error('Error approving user:', error);

    return res.status(500).json({
      error: 'Failed to approve user'
    });
  }
};
 


/**
 * @swagger
 * /api/v1/auth/login:
 *   post:
 *     summary: Log in a user
 *     description: Authenticates a user with the provided email and password.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               email:
 *                 type: string
 *                 example: johndoe@example.com
 *               password:
 *                 type: string
 *                 example: Password123
 *     responses:
 *       200:
 *         description: Successful login with JWT token and user information.
 *       400:
 *         description: Bad request. Incorrect email/password combination or account locked.
 */
exports.login = async (req, res) => {
  try {
    const user = await User.findOne({ email: req.body.email });
    if (!user) return res.status(400).json({ error: 'Incorrect email and password combination' });

    if (user.failedLoginAttempts !== null && user.failedLoginAttempts !== undefined && user.failedLoginAttempts > 4) {
      return res.status(400).json({ error: 'Incorrect email and password combination' });
    }

    const isValidPassword = await bcrypt.compare(req.body.password, user.password_hash);
    if (!isValidPassword) {
      user.failedLoginAttempts = (user.failedLoginAttempts !== null && user.failedLoginAttempts !== undefined) ? user.failedLoginAttempts + 1 : 1;
      await user.save();
      return res.status(400).json({ error: 'Incorrect email and password combination' });
    }

    if (BLOCKED_ACCOUNT_STATUSES.includes(user.approvalStatus)) {
      return res.status(403).json({ error: 'This account is not active. Please contact your organization admin.' });
    }

    if (!user.role || !isValidObjectId(user.role)) {
      return res.status(400).json({
        error: 'Your account has a missing or invalid role. Please contact an administrator.'
      });
    }

    const userRole = await Role.findOne({ _id: user.role });

    if (
      !userRole ||
      typeof userRole.name !== 'string' ||
      !userRole.name.trim()
    ) {
      return res.status(400).json({
        error: 'Your account has a missing or invalid role. Please contact an administrator.'
      });
    }
    user.failedLoginAttempts = 0;
    await user.save();

    const token = jwt.sign(
      { _id: user._id, email: user.email },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    const currentDate = new Date();
    const lastChangeDate = new Date(user.lastPasswordChange);

    const timeDifference = currentDate.getTime() - lastChangeDate.getTime();
    const daysSinceLastChange = Math.floor(timeDifference / (1000 * 60 * 60 * 24));
    const daysRemaining = 90 - daysSinceLastChange;

    const userResponse = {
      id: user._id,
      fullname: user.fullname,
      email: user.email,
      lastPasswordChange: user.lastPasswordChange,
      created_at: user.created_at,
      updated_at: user.updated_at,
      role: userRole.name,
      twoFactorRequired: userRole.name.toLowerCase() !== 'nurse' // Add twoFactorRequired field
    };

    const response = { user: userResponse, token };

    if (daysRemaining <= 5) {
      response.passwordExpiryReminder = `Your password will expire in ${daysRemaining} days. Please change it soon.`;
    }

    res.status(200).json(response);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};


/**
 * @swagger
 * /api/v1/auth/send-pin:
 *   post:
 *     summary: Request OTP for email verification
 *     description: OTP issuance is temporarily disabled. No OTP is generated or sent.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               email:
 *                 type: string
 *                 example: johndoe@example.com
 *     responses:
 *       503:
 *         description: OTP issuance is temporarily unavailable.
 */
exports.sendOTP = async (req, res) => {
    // OTP issuance is temporarily disabled.
    return res.status(503).json({
        error: 'OTP issuance is temporarily unavailable'
    });

    // Original OTP logic (inactive due to the testing )
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  const user = await User.findOne({ email: email });
  if (!user) return res.status(400).json({ error: 'User not found' });

  // Generate OTP
  const otp = generateOTP();

  try {
    // Remove any existing OTPs for this email (useful to avoid duplicates)
    await OTP.deleteMany({ email });

    // Create new OTP entry
    const otpEntry = new OTP({ email, otp });
    await otpEntry.save();

    console.log("user full name is: " + user.fullname);
    console.log("user first name is: " + user.fullname.split(" ")[0]);
    console.log("user first[0] name is: " + user.fullname.split(" "));

    const firstName = user.fullname.split(" ")[0];

    // Send OTP email
    await sendPinCodeVerificationEmail(email, firstName, otp);
    res.status(200).json({ message: 'OTP sent to your email address' });
  } catch (error) {
    console.error('Error saving OTP or sending email:', error);
    res.status(500).json({ error: 'Error processing your request' });
  }
};


/**
 * @swagger
 * /api/v1/auth/verify-pin:
 *   post:
 *     summary: Verify OTP
 *     description: Verifies and consumes a valid six-digit OTP associated with the supplied email address. OTPs expire after five minutes.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - otp
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: johndoe@example.com
 *               otp:
 *                 type: string
 *                 pattern: '^[0-9]{6}$'
 *                 example: '123456'
 *     responses:
 *       200:
 *         description: OTP verified successfully.
 *       400:
 *         description: Missing or invalid email or OTP, or invalid or expired OTP record.
 *       500:
 *         description: Internal server error. Error processing the request.
 */
exports.verifyOTP = async (req, res) => {
  const { email, otp } = req.body;

  if (!email || !otp) {
    return res.status(400).json({ error: 'Email and OTP are required' });
  }

  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Invalid email format' });
  }

  if (typeof otp !== 'string' || !/^[0-9]{6}$/.test(otp)) {
    return res.status(400).json({ error: 'OTP must be a six-digit string' });
  }

  try {
    const cutoff = new Date(Date.now() - 5 * 60 * 1000);
    const otpRecord = await OTP.findOneAndDelete({
      email,
      otp,
      createdAt: { $gt: cutoff }
    });

    if (!otpRecord) {
      return res.status(400).json({ error: 'Invalid or expired OTP' });
    }
    res.status(200).json({ message: 'OTP verified successfully' });
  } catch (error) {
    console.error('Error verifying OTP:', error);
    res.status(500).json({ error: 'Error processing your request' });
  }
};


/**
 * @swagger
 * /api/v1/auth/change-password:
 *   post:
 *     summary: Change a user's password
 *     description: Allows a user to change their password by providing the old and new passwords.
 *     tags:
 *       - Authentication
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               oldPassword:
 *                 type: string
 *                 example: OldPassword123
 *               newPassword:
 *                 type: string
 *                 example: NewPassword123
 *               confirmPassword:
 *                 type: string
 *                 example: NewPassword123
 *     responses:
 *       200:
 *         description: Password changed successfully.
 *       400:
 *         description: Bad request. Incorrect old password or new passwords don't match.
 */
exports.changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword, confirmPassword } = req.body;

    if (!oldPassword || !newPassword || !confirmPassword) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match' });
    }

    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).send({ error: 'User not found' });
    }

    const isValidPassword = await bcrypt.compare(oldPassword, user.password_hash);

    if (!isValidPassword) {
      return res.status(400).json({ error: 'Incorrect old password' });
    }

    user.password_hash = newPassword;
    user.lastPasswordChange = Date.now();
    user.failedLoginAttempts = 0;
    await user.save();

    res.status(200).json({ message: 'Password changed successfully' });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

/**
 * @swagger
 * /api/v1/auth/reset-password-request:
 *   post:
 *     summary: Request a password reset
 *     description: >
 *       Sends a password reset link if the email address is registered.
 *       Registered and unregistered email addresses receive the same
 *       HTTP 200 response to prevent account enumeration.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               email:
 *                 type: string
 *                 example: johndoe@example.com
 *     responses:
 *       200:
 *         description: >
 *           Both registered and unregistered email addresses receive
 *           the same generic response.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SuccessMessage'
 *             example:
 *               message: "If an account matches that email address, we have sent a password reset link"
 *       400:
 *         description: Missing or invalid email.
 *       500:
 *         description: Internal server error.
 */

exports.requestPasswordReset = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Please provide an email' });
    }

    const user = await User.findOne({ email });

    if (!user) {
      // Returns a generic success response to prevent email enumeration.
      return res.status(200).send({ message: 'If an account matches that email address, we have sent a password reset link' });
    }

    const token = jwt.sign({ _id: user._id }, process.env.JWT_SECRET, { expiresIn: '15m' });

    const firstName = user.fullname ? user.fullname.split(" ")[0] : "";

    try {
      await sendPasswordResetEmail(email, firstName, token);
    } catch (mailError) {
      console.error('Failed to send password reset email:', mailError);
    }

    // Send the token to the user's email
    res.status(200).json({ message: 'If an account matches that email address, we have sent a password reset link' });
  } catch (error) {
    console.error('Password reset request failed:', error);
    res.status(500).json({ error: 'Unable to process password reset request' });
  }
};


/**
 * @swagger
 * /api/v1/auth/reset-password:
 *   get:
 *     summary: Render password reset page
 *     description: Renders a page for resetting the password using a valid reset token.
 *     tags:
 *       - Authentication
 *     parameters:
 *       - name: token
 *         in: query
 *         required: true
 *         description: JWT reset token
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Renders the password reset page.
 *       400:
 *         description: Invalid or expired token.
 */
exports.renderPasswordResetPage = (req, res) => {
  const { token } = req.query;

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (!decoded) {
      return res.status(400).send('Invalid or expired token');
    }

    // If everything is valid, render the reset password form
    res.render('reset-password', { token });
  } catch (error) {
    res.status(400).send({ error: 'Invalid or expired token' });
  }
};


/**
 * @swagger
 * /api/v1/auth/reset-password:
 *   post:
 *     summary: Reset password
 *     description: Resets the user's password using the reset token.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               token:
 *                 type: string
 *                 example: "JWT_TOKEN_HERE"
 *               newPassword:
 *                 type: string
 *                 example: NewPassword123
 *               confirmPassword:
 *                 type: string
 *                 example: NewPassword123
 *     responses:
 *       200:
 *         description: Password has been updated successfully.
 *       400:
 *         description: Invalid or expired token, or passwords don't match.
 */
exports.resetPassword = async (req, res) => {
  const { token, newPassword, confirmPassword } = req.body;

  try {
    if (!newPassword || !confirmPassword) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded._id);

    if (!user) {
      return res.status(400).send({ error: 'Invalid token or user not found.' });
    }

    user.password_hash = newPassword;
    user.lastPasswordChange = Date.now();
    user.failedLoginAttempts = 0;
    await user.save();

    res.status(200).json({ message: 'Password has been updated successfully' });
  } catch (error) {
    res.status(400).send({ error: 'Invalid or expired token' });
  }
};

exports.searchUser = async (req, res) => {
        try {

        const { search } = req.query;

        // Validate input
        if (!search || search.trim() === "") {
            return res.status(400).json({
                success: false,
                message: "Search text is required."
            });
        }

        // Normalize search string
        const normalizedSearch = normalizeName(search);
        

        // Split search into individual words
        const searchTokens = normalizedSearch
    .split(" ")
    .filter(token => token.length > 0);
      

         // Fetch all users
const users = await User.find({ _id: { $in: req.scope.staffIds } }, "_id fullname").lean();
// First check whether the search text matches a user ID
const userById = users.find(
    user => String(user._id) === search.trim()
);

if (userById) {
    return res.status(200).json({
        success: true,
        count: 1,
        users: [
            {
                userId: userById._id,
                fullname: userById.fullname
            }
        ]
    });
}


        // Find all matching users
        const matchedUsers = users.filter((user) => {

            if (!user.fullname) return false;

            const normalizedStoredName = normalizeName(user.fullname);

const storedTokens = normalizedStoredName.split(" ");
const matches = searchTokens.every((token) => {
    return storedTokens.includes(token);
});
return matches;
        });
        

        // No users found
        if (matchedUsers.length === 0) {
            return res.status(404).json({
                success: false,
                message: "No users found."
            });
        }

        // Return matching users
        return res.status(200).json({
            success: true,
            count: matchedUsers.length,
            users: matchedUsers.map((user) => ({
                userId: user._id,
                fullname: user.fullname
            }))
        });

    } catch (error) {
        console.error("Search user failed:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error."
        });
    }
};