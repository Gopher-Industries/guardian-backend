const mongoose = require('mongoose');
const verifyToken = require('./verifyToken');
const User = require('../models/User');
const Organization = require('../models/Organization');
require('../models/Role');

function isObjectId(value) {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

function authenticate(req, res, next) {
  if (!/^Bearer \S+$/.test(req.get('Authorization') || '')) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  return verifyToken(req, res, next);
}

async function requireBillingAdmin(req, res, next) {
  const { _id, email, exp } = req.user || {};
  // Login tokens include email and expiry. Password-reset tokens use the same
  // signer and carry an ID but no email.
  if (!isObjectId(_id) || typeof email !== 'string' || !email || !Number.isFinite(exp)) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  try {
    const user = await User.findOne({ _id, email })
      .select('role organization approvalStatus deactivatedAt')
      .populate('role', 'name')
      .lean();

    if (!user || user.role?.name?.toLowerCase() !== 'admin' || user.deactivatedAt ||
        user.approvalStatus !== 'approved') {
      return res.status(403).json({ message: 'Subscription access denied' });
    }

    const membership = [{ createdBy: user._id }, { staff: user._id }];
    if (user.organization) membership.push({ _id: user.organization });
    req.subscriptionMembership = { active: true, $or: membership };
    return next();
  } catch {
    return res.status(500).json({ message: 'Unable to verify subscription access' });
  }
}

async function listOrganizations(req, res, next) {
  if (Object.keys(req.query).length) return res.status(400).json({ message: 'Invalid query' });
  try {
    const orgs = await Organization.find(req.subscriptionMembership)
      .select('_id name').sort({ name: 1, _id: 1 }).lean();
    return res.json({ data: orgs.map(org => ({ id: org._id, name: org.name })) });
  } catch (error) {
    return next(error);
  }
}

async function authorize(req, res, next) {
  const { orgId } = req.query;
  if (orgId !== undefined && !isObjectId(orgId)) {
    return res.status(400).json({ message: 'Invalid organisation identifier' });
  }
  try {
    const filter = { ...req.subscriptionMembership };
    if (orgId !== undefined) filter._id = new mongoose.Types.ObjectId(orgId);

    const organizations = await Organization.find(filter).select('_id').limit(2).lean();
    if (!organizations.length) {
      return res.status(403).json({ message: 'Subscription access denied' });
    }
    if (organizations.length > 1) {
      return res.status(400).json({ message: 'Specify an organisation with orgId' });
    }

    req.subscriptionOrganization = organizations[0]._id;
    return next();
  } catch {
    return res.status(500).json({ message: 'Unable to verify subscription access' });
  }
}

module.exports = { authenticate, requireBillingAdmin, listOrganizations, authorize, isObjectId };
