#!/usr/bin/env node
// Creates an approved admin account and an organisation they run, for local
// development only. Public registration can't create admins, so use this on
// your own machine instead:
//
//   npm run create-admin -- --email admin@example.com --password 'Password123!'
//
// Optional: --name "Admin User" --org "Local Dev Organisation".
// Uses MONGODB_URI from .env. Refuses to run when NODE_ENV=production and
// never changes an account that already exists.
require('dotenv').config();
const mongoose = require('mongoose');

const User = require('../src/models/User');
const Role = require('../src/models/Role');
const Organization = require('../src/models/Organization');
const seedRoles = require('../src/seedRoles');

function readArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key.startsWith('--') && argv[i + 1] !== undefined) {
      args[key.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

async function run() {
  if (process.env.NODE_ENV === 'production') {
    console.error('This script is for local development only (NODE_ENV=production).');
    return 1;
  }

  const args = readArgs(process.argv.slice(2));
  const email = String(args.email || '').trim().toLowerCase();
  const password = args.password || '';
  const fullname = args.name || 'Admin User';
  const orgName = args.org || 'Local Dev Organisation';

  if (!email || !password) {
    console.error('Usage: npm run create-admin -- --email <email> --password <password> [--name <name>] [--org <organisation>]');
    return 1;
  }
  if (password.length < 6) {
    console.error('Password must be at least 6 characters long.');
    return 1;
  }

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set. Add it to .env first.');
    return 1;
  }

  mongoose.set('strictQuery', false);
  await mongoose.connect(uri);

  try {
    await seedRoles();
    const adminRole = await Role.findOne({ name: 'admin' });

    if (await User.exists({ email })) {
      console.error(`An account with ${email} already exists. Use another email.`);
      return 1;
    }

    const now = new Date();
    const admin = new User({
      fullname,
      email,
      password_hash: password, // hashed by the User model's pre-save hook
      role: adminRole._id,
      approvalStatus: 'approved',
      approvedAt: now,
    });
    await admin.save();

    const org = await Organization.create({
      name: orgName,
      createdBy: admin._id,
      staff: [admin._id],
      active: true,
    });
    admin.organization = org._id;
    await admin.save();

    console.log(`Created admin ${email} with organisation "${org.name}". Log in with POST /api/v1/auth/login.`);
    return 0;
  } finally {
    await mongoose.connection.close();
  }
}

run()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    console.error('Could not create the admin:', error.message || error);
    process.exitCode = 1;
  });
