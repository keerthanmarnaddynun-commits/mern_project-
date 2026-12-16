process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_lostfound_super_secure';
process.env.ALLOWED_EMAIL_DOMAIN = 'campus.edu';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');

// Mock database connection before importing app
jest.mock('../config/db', () => jest.fn().mockResolvedValue(true));

// Mock Mongoose to prevent actual database connections and avoid hanging handles
jest.mock('mongoose', () => {
  const actualMongoose = jest.requireActual('mongoose');
  const mockSession = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    abortTransaction: jest.fn(),
    endSession: jest.fn().mockResolvedValue(true),
    withTransaction: jest.fn(async (cb) => cb()),
  };
  return {
    ...actualMongoose,
    connect: jest.fn().mockResolvedValue(true),
    startSession: jest.fn().mockResolvedValue(mockSession),
    mockSessionInstance: mockSession,
    connection: {
      ...actualMongoose.connection,
      close: jest.fn().mockResolvedValue(true),
      readyState: 1,
      on: jest.fn(),
      once: jest.fn(),
    },
  };
});

// Mock Mongoose models to isolate tests from database state
jest.mock('../models/User');
jest.mock('../models/Item');
jest.mock('../models/Claim');
jest.mock('../models/Dispute');
jest.mock('../models/Notification');
jest.mock('../models/Activity', () => ({
  create: jest.fn().mockResolvedValue({}),
  updateMany: jest.fn().mockResolvedValue({}),
}));
jest.mock('../models/AuditLog', () => ({
  create: jest.fn().mockResolvedValue({}),
  find: jest.fn().mockReturnValue({
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue([]),
  }),
  countDocuments: jest.fn().mockResolvedValue(0),
}));

const User = require('../models/User');
const Item = require('../models/Item');
const Claim = require('../models/Claim');
const Dispute = require('../models/Dispute');
const Notification = require('../models/Notification');
const Activity = require('../models/Activity');
const AuditLog = require('../models/AuditLog');
const mongoose = require('mongoose');
const app = require('../server');

describe('Security & Access Control Integration Tests', () => {
  // Valid MongoDB ObjectIds
  const userAId = '507f1f77bcf86cd799439011';
  const userBId = '507f1f77bcf86cd799439012';
  const unverifiedUserId = '507f1f77bcf86cd799439099';
  const adminId = '000000000000000000000000';
  const itemBId = '507f1f77bcf86cd799439021';
  const claimBId = '507f1f77bcf86cd799439031';

  // Mock User documents
  const mockUserA = {
    _id: userAId,
    name: 'Alice Student',
    email: 'alice@campus.edu',
    role: 'user',
    department: 'Computer Science',
    tokenVersion: 0,
    isVerified: true,
    password: '$2a$10$abcdefghijklmnopqrstuu',
    save: jest.fn().mockResolvedValue(true),
    toObject: () => ({
      _id: userAId,
      name: 'Alice Student',
      email: 'alice@campus.edu',
      role: 'user',
      department: 'Computer Science',
      tokenVersion: 0,
      isVerified: true,
    }),
  };

  const mockUserB = {
    _id: userBId,
    name: 'Bob Scholar',
    email: 'bob@campus.edu',
    role: 'user',
    department: 'Physics',
    tokenVersion: 0,
    isVerified: true,
    password: '$2a$10$abcdefghijklmnopqrstuu',
    save: jest.fn().mockResolvedValue(true),
    toObject: () => ({
      _id: userBId,
      name: 'Bob Scholar',
      email: 'bob@campus.edu',
      role: 'user',
      department: 'Physics',
      tokenVersion: 0,
      isVerified: true,
    }),
  };

  const mockUserUnverified = {
    _id: unverifiedUserId,
    name: 'Unverified Student',
    email: 'unverified@campus.edu',
    role: 'user',
    department: 'Biology',
    tokenVersion: 0,
    isVerified: false,
    password: '$2a$10$abcdefghijklmnopqrstuu',
    save: jest.fn().mockResolvedValue(true),
    toObject: () => ({
      _id: unverifiedUserId,
      name: 'Unverified Student',
      email: 'unverified@campus.edu',
      role: 'user',
      department: 'Biology',
      tokenVersion: 0,
      isVerified: false,
    }),
  };

  const mockAdminUser = {
    _id: adminId,
    name: 'System Admin',
    email: 'admin@campus.edu',
    role: 'admin',
    department: null,
    toObject: () => ({
      _id: adminId,
      name: 'System Admin',
      email: 'admin@campus.edu',
      role: 'admin',
      department: null,
    }),
  };

  // Mock Item owned by User B
  const mockItemB = {
    _id: itemBId,
    title: 'Water Bottle',
    description: 'Blue insulated water bottle found in library',
    category: 'Personal Belongings',
    type: 'found',
    location: 'Campus Library 2nd Floor',
    date_occurred: '2026-10-24',
    contact_email: 'bob@campus.edu',
    contact_phone: null,
    postedBy: userBId,
    status: 'pending',
    is_resolved: false,
    custodyStatus: 'not_handed_over',
    save: jest.fn().mockResolvedValue(true),
    deleteOne: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 }),
  };

  // Mock Claim submitted by User B
  const mockClaimB = {
    _id: claimBId,
    itemId: itemBId,
    lostItemId: '507f1f77bcf86cd799439041',
    claimant: userBId,
    status: 'pending',
    save: jest.fn().mockResolvedValue(true),
    deleteOne: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 }),
  };

  // Generated JWT tokens
  let userAToken;
  let userBToken;
  let unverifiedToken;
  let adminToken;

  // HttpOnly Cookie strings
  let userACookie;
  let userBCookie;
  let unverifiedCookie;
  let adminCookie;
  let csrfToken;

  beforeAll(() => {
    const secret = process.env.JWT_SECRET;

    userAToken = jwt.sign({ id: userAId, userId: userAId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' });
    userBToken = jwt.sign({ id: userBId, userId: userBId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' });
    unverifiedToken = jwt.sign({ id: unverifiedUserId, userId: unverifiedUserId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' });
    adminToken = jwt.sign(
      { email: 'admin@campus.edu', role: 'admin' },
      secret,
      { expiresIn: '1h' }
    );

    csrfToken = crypto.randomBytes(32).toString('hex');
    userACookie = `token=${userAToken}; csrfToken=${csrfToken}`;
    userBCookie = `token=${userBToken}; csrfToken=${csrfToken}`;
    unverifiedCookie = `token=${unverifiedToken}; csrfToken=${csrfToken}`;
    adminCookie = `token=${adminToken}; csrfToken=${csrfToken}`;
  });

  beforeEach(() => {
    jest.clearAllMocks();

    // Default mock behavior for User.findById
    User.findById.mockImplementation((id) => {
      const idStr = id ? id.toString() : '';
      let doc = null;
      if (idStr === userAId) doc = mockUserA;
      else if (idStr === userBId) doc = mockUserB;
      else if (idStr === unverifiedUserId) doc = mockUserUnverified;
      else if (idStr === adminId) doc = mockAdminUser;

      const p = Promise.resolve(doc);
      p.select = jest.fn().mockResolvedValue(doc);
      return p;
    });

    User.findByIdAndUpdate = jest.fn().mockImplementation((id, update) => {
      return Promise.resolve(mockUserA);
    });

    User.findByIdAndDelete = jest.fn().mockResolvedValue(mockUserA);

    // Default mock behavior for User.findOne (returns null for bad login attempts)
    User.findOne.mockReturnValue({
      select: jest.fn().mockResolvedValue(null),
    });

    // Default mock behavior for Item
    Item.find = jest.fn().mockResolvedValue([]);
    Item.deleteMany = jest.fn().mockResolvedValue({ acknowledged: true });
    Claim.deleteMany = jest.fn().mockResolvedValue({ acknowledged: true });

    // Default mock behavior for Item.findById
    Item.findById.mockImplementation((id) => {
      const idStr = id ? id.toString() : '';
      if (idStr === itemBId) {
        return Promise.resolve({
          ...mockItemB,
          save: jest.fn().mockResolvedValue(true),
          deleteOne: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 }),
        });
      }
      return Promise.resolve(null);
    });

    // Default mock behavior for Claim.findById
    Claim.findById.mockImplementation((id) => {
      const idStr = id ? id.toString() : '';
      if (idStr === claimBId) {
        return Promise.resolve({
          ...mockClaimB,
          save: jest.fn().mockResolvedValue(true),
          deleteOne: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 }),
        });
      }
      return Promise.resolve(null);
    });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
  });

  // =========================================================================
  // Test Suite 1: Authentication (HttpOnly Cookies)
  // =========================================================================
  describe('Test Suite 1: Authentication (HttpOnly Cookies)', () => {
    it('should reject access with 401 Unauthorized when no token cookie is provided', async () => {
      const response = await request(app)
        .get('/api/auth/me');

      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty('message');
      expect(response.body.message).toMatch(/not authorized/i);
    });

    it('should grant access with 200 OK when a valid token cookie is provided', async () => {
      const response = await request(app)
        .get('/api/auth/me')
        .set('Cookie', [userACookie]);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('email', 'alice@campus.edu');
      expect(response.body).toHaveProperty('name', 'Alice Student');
    });
  });

  // =========================================================================
  // Test Suite 2: Broken Object Level Authorization (BOLA)
  // =========================================================================
  describe('Test Suite 2: Broken Object Level Authorization (BOLA)', () => {
    it('should return 403 Forbidden when User A attempts to PATCH an Item owned by User B', async () => {
      const response = await request(app)
        .patch(`/api/items/${itemBId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ title: 'Tampered Title by User A' });

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty('message');
      expect(response.body.message).toMatch(/not authorized to modify this record/i);
    });

    it('should return 403 Forbidden when User A attempts to DELETE an Item owned by User B', async () => {
      const response = await request(app)
        .delete(`/api/items/${itemBId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty('message');
      expect(response.body.message).toMatch(/not authorized to modify this record/i);
    });

    it('should return 403 Forbidden when User A attempts to DELETE a Claim owned by User B', async () => {
      const response = await request(app)
        .delete(`/api/claims/${claimBId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty('message');
      expect(response.body.message).toMatch(/not authorized to modify this record/i);
    });

    it('should return 200 OK when an Admin modifies User B item (admin bypasses BOLA)', async () => {
      const response = await request(app)
        .patch(`/api/items/${itemBId}`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ title: 'Admin Authorized Modification' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('_id', itemBId);
    });

    it('should return 200 OK when an Admin deletes User B item (admin bypasses BOLA)', async () => {
      const response = await request(app)
        .delete(`/api/items/${itemBId}`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('message', 'Item deleted successfully');
    });
  });

  // =========================================================================
  // Test Suite 3: Rate Limiting
  // =========================================================================
  describe('Test Suite 3: Rate Limiting', () => {
    it('should allow first 10 login attempts and block the 11th with 429 Too Many Requests from the same IP', async () => {
      const mockIp = '198.51.100.42'; // Dedicated RFC 5737 TEST-NET-2 IP address for isolation

      for (let attempt = 1; attempt <= 11; attempt++) {
        const response = await request(app)
          .post('/api/users/login')
          .set('X-Forwarded-For', mockIp)
          .send({
            email: 'unauthorized_attempt@campus.edu',
            password: 'incorrectPassword123',
          });

        if (attempt <= 10) {
          // Standard failure response (401 Unauthorized for invalid credentials)
          expect(response.status).not.toBe(429);
          expect(response.status).toBe(401);
          expect(response.body).toHaveProperty('message', 'Invalid email or password');
        } else {
          // 11th attempt must be rate-limited by loginEmailLimiter (limit: 10)
          expect(response.status).toBe(429);
          expect(response.body).toHaveProperty(
            'message',
            'Too many login attempts from this IP, please try again after 15 minutes'
          );
        }
      }
    });
  });

  // =========================================================================
  // Test Suite 4: Security Headers & Helmet Configuration
  // =========================================================================
  describe('Test Suite 4: Security Headers & Helmet Configuration', () => {
    it('should set strict security headers and disable X-Powered-By', async () => {
      const response = await request(app).get('/');

      expect(response.status).toBe(200);
      expect(response.headers['x-powered-by']).toBeUndefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(response.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
      expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(response.headers['content-security-policy']).toBeDefined();
      expect(response.headers['content-security-policy']).toContain("default-src 'self'");
      // HSTS must only be enabled in production; in test/dev it should not be present
      expect(response.headers['strict-transport-security']).toBeUndefined();
    });

    it('should return malformed JSON syntax error with status 400', async () => {
      const response = await request(app)
        .post('/api/users/login')
        .set('Content-Type', 'application/json')
        .send('{"invalidJson: ');

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('message', 'Malformed request body.');
    });
  });

  // =========================================================================
  // Test Suite 5: Centralized Error Handling & Leak Prevention
  // =========================================================================
  describe('Test Suite 5: Centralized Error Handling', () => {
    const errorHandler = require('../middleware/errorHandler');

    const mockRes = () => {
      const res = {};
      res.statusCode = 200;
      res.headersSent = false;
      res.status = jest.fn().mockImplementation((code) => {
        res.statusCode = code;
        return res;
      });
      res.json = jest.fn().mockImplementation((data) => {
        res.body = data;
        return res;
      });
      return res;
    };

    it('should delegate to next(err) if headers are already sent', () => {
      const next = jest.fn();
      const res = mockRes();
      res.headersSent = true;
      const err = new Error('Header error');

      errorHandler(err, {}, res, next);
      expect(next).toHaveBeenCalledWith(err);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('should handle Multer LIMIT_FILE_SIZE error with 413 and safe message', () => {
      const next = jest.fn();
      const res = mockRes();
      const err = new Error('File too large');
      err.code = 'LIMIT_FILE_SIZE';

      errorHandler(err, { method: 'POST', url: '/api/upload' }, res, next);
      expect(res.status).toHaveBeenCalledWith(413);
      expect(res.body).toHaveProperty('message', 'File too large. Maximum size is 5MB.');
    });

    it('should handle Mongoose CastError with 400 and safe message', () => {
      const next = jest.fn();
      const res = mockRes();
      const err = new Error('Cast to ObjectId failed for value "invalid" at path "_id"');
      err.name = 'CastError';

      errorHandler(err, { method: 'GET', url: '/api/items/invalid' }, res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toHaveProperty('message', 'Invalid request input.');
    });

    it('should handle Mongoose ValidationError with 400 and safe message', () => {
      const next = jest.fn();
      const res = mockRes();
      const err = new Error('Item validation failed: title: Path `title` is required.');
      err.name = 'ValidationError';

      errorHandler(err, { method: 'POST', url: '/api/items' }, res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toHaveProperty('message', 'Invalid request input.');
    });

    it('should handle Mongo duplicate key error (11000) with 400 and safe message', () => {
      const next = jest.fn();
      const res = mockRes();
      const err = new Error('E11000 duplicate key error collection: test.users index: email_1 dup key: { email: "alice@campus.edu" }');
      err.code = 11000;

      errorHandler(err, { method: 'POST', url: '/api/users/register' }, res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toHaveProperty('message', 'Resource already exists.');
    });

    it('should never leak stack traces or internal details in production', () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';

      const next = jest.fn();
      const res = mockRes();
      const err = new Error('Fatal database connection failed at mongodb://admin:secret@cluster0.db.net/prod');
      err.stack = 'Error: Fatal database connection\n    at internal/db.js:42:15';

      errorHandler(err, { method: 'GET', url: '/api/items' }, res, next);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.body).toEqual({ message: 'Internal server error' });
      expect(res.body.stack).toBeUndefined();
      expect(res.body.error).toBeUndefined();

      process.env.NODE_ENV = originalEnv;
    });

    it('should securely log errors server-side without leaking sensitive tokens or passwords', () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const next = jest.fn();
      const res = mockRes();
      const err = new Error('Database query failure');
      const req = {
        method: 'POST',
        url: '/api/users/login',
        ip: '127.0.0.1',
        query: { token: 'secret_jwt_token', name: 'Alice' },
        params: { password: 'myPassword123' },
      };

      errorHandler(err, req, res, next);

      expect(consoleSpy).toHaveBeenCalled();
      const loggedData = consoleSpy.mock.calls[0][1];
      expect(loggedData.query.token).toBe('[REDACTED]');
      expect(loggedData.params.password).toBe('[REDACTED]');
      expect(loggedData.query.name).toBe('Alice');

      consoleSpy.mockRestore();
    });
  });

  // =========================================================================
  // Test Suite 6: Server-side JWT Revocation with tokenVersion
  // =========================================================================
  describe('Test Suite 6: Server-side JWT Revocation (tokenVersion)', () => {
    it('should reject request with 401 when tokenVersion in token does not match user tokenVersion in DB', async () => {
      // Token has tokenVersion: 0, but user in DB has tokenVersion: 1 (e.g. after logout or password change)
      const userWithRevokedSession = {
        ...mockUserA,
        tokenVersion: 1,
      };

      User.findById.mockImplementationOnce(() => {
        const p = Promise.resolve(userWithRevokedSession);
        p.select = jest.fn().mockResolvedValue(userWithRevokedSession);
        return p;
      });

      const response = await request(app)
        .get('/api/auth/me')
        .set('Cookie', [userACookie]);

      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty(
        'message',
        'Session expired or invalid. Please log in again.'
      );
    });

    it('should reject request with 401 if user does not exist in DB regardless of token payload', async () => {
      User.findById.mockImplementationOnce(() => {
        const p = Promise.resolve(null);
        p.select = jest.fn().mockResolvedValue(null);
        return p;
      });

      const response = await request(app)
        .get('/api/auth/me')
        .set('Cookie', [userACookie]);

      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty(
        'message',
        'Session expired or invalid. Please log in again.'
      );
    });

    it('should atomically increment tokenVersion on logout and clear cookies even if token is expired', async () => {
      const expiredToken = jwt.sign(
        { id: userAId, userId: userAId, role: 'user', tokenVersion: 0 },
        process.env.JWT_SECRET,
        { expiresIn: '-10s' }
      );

      const response = await request(app)
        .post('/api/auth/logout')
        .set('Cookie', [`token=${expiredToken}`]);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('message', 'Logged out successfully');

      // Verify User.findByIdAndUpdate was called to increment tokenVersion
      expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
        userAId,
        { $inc: { tokenVersion: 1 } }
      );

      // Verify cookies are cleared
      const setCookieHeaders = response.headers['set-cookie'] || [];
      const tokenCookieCleared = setCookieHeaders.some((header) =>
        header.includes('token=;') || header.includes('token=') && header.includes('Expires=')
      );
      expect(tokenCookieCleared).toBe(true);
    });

    it('should atomically increment tokenVersion on password change', async () => {
      const bcrypt = require('bcryptjs');
      jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);

      const response = await request(app)
        .post('/api/users/change-password')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          currentPassword: 'currentPassword123',
          newPassword: 'newSecurePassword456!',
        });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('message', 'Password changed successfully');

      expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
        userAId,
        expect.objectContaining({
          $inc: { tokenVersion: 1 },
        })
      );

      bcrypt.compare.mockRestore();
    });

    it('should stage email change in pendingEmail with verification token when currentPassword is verified', async () => {
      const bcrypt = require('bcryptjs');
      jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);

      User.findOne.mockReturnValueOnce(null); // No collision with other email

      const response = await request(app)
        .patch('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          email: 'alice_new_email@campus.edu',
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(200);

      expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
        userAId,
        expect.objectContaining({
          $set: expect.objectContaining({
            pendingEmail: 'alice_new_email@campus.edu',
            pendingEmailToken: expect.any(String),
          }),
        }),
        expect.anything()
      );

      bcrypt.compare.mockRestore();
    });

    it('should atomically increment tokenVersion on account deletion', async () => {
      const bcrypt = require('bcryptjs');
      jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);

      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          confirmDelete: true,
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('message', 'Account deleted successfully');

      expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
        userAId,
        { $inc: { tokenVersion: 1 } },
        expect.anything()
      );
      expect(User.findByIdAndDelete).toHaveBeenCalledWith(userAId, expect.anything());

      bcrypt.compare.mockRestore();
    });
  });

  describe('Test Suite 7: Email Verification & Privilege Enforcement', () => {
    it('should register user as unverified with hashed token and safe response', async () => {
      User.findOne.mockResolvedValueOnce(null); // No existing email
      const fakeCreatedUser = {
        _id: '507f1f77bcf86cd799439088',
        name: 'New Student',
        email: 'newstudent@campus.edu',
        role: 'user',
        isVerified: false,
        tokenVersion: 0,
        department: 'Science',
      };
      User.create = jest.fn().mockResolvedValue(fakeCreatedUser);

      const response = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'New Student',
          email: 'newstudent@campus.edu',
          password: 'Password123!',
          department: 'Science',
        });

      expect(response.status).toBe(201);
      expect(response.body.user).toHaveProperty('isVerified', false);
      expect(response.body.user).not.toHaveProperty('emailVerificationToken');
      expect(response.body.user).not.toHaveProperty('emailVerificationTokenExpires');

      // Verify token in DB was stored as a SHA-256 hash
      expect(User.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'newstudent@campus.edu',
          isVerified: false,
          emailVerificationToken: expect.stringMatching(/^[a-f0-9]{64}$/),
          emailVerificationTokenExpires: expect.any(Date),
        })
      );
    });

    it('should block unverified user from creating items with 403 and verification message', async () => {
      const response = await request(app)
        .post('/api/items')
        .set('Cookie', [unverifiedCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          title: 'Lost Backpack',
          description: 'Black backpack left in math building',
          category: 'Personal Belongings',
          type: 'lost',
          location: 'Math Building Room 101',
          date_occurred: '2026-10-25',
        });

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty(
        'message',
        'Please verify your email address before performing this action.'
      );
    });

    it('should block unverified user from submitting claims with 403', async () => {
      const response = await request(app)
        .post(`/api/claims/${itemBId}`)
        .set('Cookie', [unverifiedCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          lostItemId: '507f1f77bcf86cd799439041',
        });

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty(
        'message',
        'Please verify your email address before performing this action.'
      );
    });

    it('should block unverified user from uploading images with 403', async () => {
      const response = await request(app)
        .post('/api/upload')
        .set('Cookie', [unverifiedCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty(
        'message',
        'Please verify your email address before performing this action.'
      );
    });

    it('should allow verified user to create items', async () => {
      Item.create = jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439090',
        title: 'Found Keys',
        postedBy: userAId,
      });

      const response = await request(app)
        .post('/api/items')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          title: 'Found Keys',
          description: 'Set of 3 keys found near fountain',
          category: 'Keys',
          type: 'found',
          location: 'Campus Fountain',
          date_occurred: '2026-10-25',
          contact_email: 'alice@campus.edu',
        });

      expect(response.status).toBe(201);
    });

    it('should allow admin to bypass email verification on privileged actions', async () => {
      Item.create = jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439091',
        title: 'Admin Created Item',
        postedBy: adminId,
      });

      const response = await request(app)
        .post('/api/items')
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          title: 'Admin Created Item',
          description: 'Official notice item',
          category: 'Other',
          type: 'found',
          location: 'Admin Office',
          date_occurred: '2026-10-25',
          contact_email: 'admin@campus.edu',
        });

      expect(response.status).toBe(201);
    });

    it('should verify email with valid token and clear token fields', async () => {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

      const userToVerify = {
        _id: unverifiedUserId,
        email: 'unverified@campus.edu',
        isVerified: false,
        emailVerificationToken: hashedToken,
        emailVerificationTokenExpires: new Date(Date.now() + 24 * 60 * 60 * 1000),
        save: jest.fn().mockResolvedValue(true),
      };

      User.findOne.mockReturnValueOnce({
        select: jest.fn().mockResolvedValue(userToVerify),
      });

      const response = await request(app)
        .get(`/api/auth/verify-email?token=${rawToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('isVerified', true);
      expect(userToVerify.isVerified).toBe(true);
      expect(userToVerify.emailVerificationToken).toBeNull();
      expect(userToVerify.emailVerificationTokenExpires).toBeNull();
      expect(userToVerify.save).toHaveBeenCalled();
    });

    it('should reject verification with an expired token', async () => {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

      const expiredUser = {
        _id: unverifiedUserId,
        email: 'unverified@campus.edu',
        isVerified: false,
        emailVerificationToken: hashedToken,
        emailVerificationTokenExpires: new Date(Date.now() - 1000), // Expired
        save: jest.fn().mockResolvedValue(true),
      };

      User.findOne.mockReturnValueOnce({
        select: jest.fn().mockResolvedValue(expiredUser),
      });

      const response = await request(app)
        .get(`/api/auth/verify-email?token=${rawToken}`);

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/expired/i);
    });

    it('should reject verification with a malformed token', async () => {
      const response = await request(app)
        .get('/api/auth/verify-email?token=not-a-valid-hex-token');

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/invalid or malformed/i);
    });

    it('should reject verification with a nonexistent or already used token', async () => {
      const rawToken = crypto.randomBytes(32).toString('hex');

      User.findOne.mockReturnValueOnce({
        select: jest.fn().mockResolvedValue(null),
      });

      const response = await request(app)
        .get(`/api/auth/verify-email?token=${rawToken}`);

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/invalid or expired/i);
    });

    it('should reject resend-verification when user is already verified', async () => {
      const response = await request(app)
        .post('/api/auth/resend-verification')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/already verified/i);
    });

    it('should resend verification email for unverified user and save new hashed token', async () => {
      mockUserUnverified.isVerified = false;
      mockUserUnverified.emailVerificationToken = null;
      mockUserUnverified.save = jest.fn().mockResolvedValue(true);

      const response = await request(app)
        .post('/api/auth/resend-verification')
        .set('Cookie', [unverifiedCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(200);
      expect(response.body.message).toMatch(/verification email sent/i);
      expect(mockUserUnverified.emailVerificationToken).toMatch(/^[a-f0-9]{64}$/);
      expect(mockUserUnverified.save).toHaveBeenCalled();
    });

    it('should promote pendingEmail and increment tokenVersion when verifying email change', async () => {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

      const userWithPendingEmail = {
        _id: userAId,
        email: 'alice@campus.edu',
        pendingEmail: 'alice_new@campus.edu',
        pendingEmailToken: hashedToken,
        pendingEmailTokenExpires: new Date(Date.now() + 24 * 60 * 60 * 1000),
        tokenVersion: 0,
        isVerified: true,
        save: jest.fn().mockResolvedValue(true),
      };

      User.findOne.mockReturnValueOnce({
        select: jest.fn().mockResolvedValue(userWithPendingEmail),
      });

      const response = await request(app)
        .post('/api/auth/verify-email')
        .send({ token: rawToken });

      expect(response.status).toBe(200);
      expect(response.body.message).toMatch(/email updated and verified successfully/i);
      expect(userWithPendingEmail.email).toBe('alice_new@campus.edu');
      expect(userWithPendingEmail.pendingEmail).toBeNull();
      expect(userWithPendingEmail.pendingEmailToken).toBeNull();
      expect(userWithPendingEmail.pendingEmailTokenExpires).toBeNull();
      expect(userWithPendingEmail.tokenVersion).toBe(1); // Revokes old sessions
      expect(userWithPendingEmail.save).toHaveBeenCalled();
    });
  });

  describe('Test Suite 8: Transactional Cascade Account Deletion', () => {
    const fs = require('fs');

    beforeEach(() => {
      Item.find.mockReturnValue({
        session: jest.fn().mockResolvedValue([
          {
            _id: itemBId,
            title: 'Lost Backpack',
            image_url: '/uploads/backpack-uuid-123.webp',
            postedBy: userAId,
          },
        ]),
      });
      Dispute.find.mockReturnValue({
        session: jest.fn().mockResolvedValue([
          {
            _id: '507f1f77bcf86cd799439055',
            itemId: itemBId,
            challengerId: userAId,
          },
        ]),
      });
      Dispute.countDocuments.mockReturnValue({
        session: jest.fn().mockResolvedValue(0),
      });
      Dispute.deleteMany.mockResolvedValue({ deletedCount: 1 });
      Claim.deleteMany.mockResolvedValue({ deletedCount: 1 });
      Notification.deleteMany.mockResolvedValue({ deletedCount: 1 });
      Activity.updateMany.mockResolvedValue({ modifiedCount: 1 });
      Item.deleteMany.mockResolvedValue({ deletedCount: 1 });
      Item.findByIdAndUpdate.mockResolvedValue({});
      User.findByIdAndUpdate.mockResolvedValue({});
      User.findByIdAndDelete.mockResolvedValue({});
    });

    it('should successfully execute transactional cascade deletion and remove upload files', async () => {
      const bcrypt = require('bcryptjs');
      jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);
      const unlinkSpy = jest.spyOn(fs.promises, 'unlink').mockResolvedValue();

      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          confirmDelete: true,
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('message', 'Account deleted successfully');

      // Verify transaction session was started and ended
      expect(mongoose.startSession).toHaveBeenCalled();

      // Verify cascade operations received the session
      expect(Claim.deleteMany).toHaveBeenCalledWith({ claimant: userAId }, expect.objectContaining({ session: expect.anything() }));
      expect(Dispute.deleteMany).toHaveBeenCalledWith({ _id: { $in: expect.any(Array) } }, expect.objectContaining({ session: expect.anything() }));
      expect(Notification.deleteMany).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ session: expect.anything() }));
      expect(Activity.updateMany).toHaveBeenCalledWith(
        { userId: userAId },
        expect.objectContaining({
          $set: expect.objectContaining({
            userId: null,
            actorName: 'Deleted User',
          }),
        }),
        expect.objectContaining({ session: expect.anything() })
      );
      expect(Item.deleteMany).toHaveBeenCalledWith({ postedBy: userAId }, expect.objectContaining({ session: expect.anything() }));
      expect(User.findByIdAndUpdate).toHaveBeenCalledWith(userAId, { $inc: { tokenVersion: 1 } }, expect.objectContaining({ session: expect.anything() }));
      expect(User.findByIdAndDelete).toHaveBeenCalledWith(userAId, expect.objectContaining({ session: expect.anything() }));

      // Verify physical upload file was unlinked post-commit
      expect(unlinkSpy).toHaveBeenCalledWith(expect.stringContaining('backpack-uuid-123.webp'));

      bcrypt.compare.mockRestore();
      unlinkSpy.mockRestore();
    });

    it('should roll back cleanly and not delete physical files if transaction fails', async () => {
      const bcrypt = require('bcryptjs');
      jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);
      const unlinkSpy = jest.spyOn(fs.promises, 'unlink').mockResolvedValue();

      // Simulate database failure during transaction
      Claim.deleteMany.mockRejectedValueOnce(new Error('Simulated DB write conflict'));

      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          confirmDelete: true,
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(500);
      expect(response.body).toHaveProperty('message', 'Account deletion failed. Please try again.');

      // CRITICAL: File unlink must NOT be called if transaction failed
      expect(unlinkSpy).not.toHaveBeenCalled();

      bcrypt.compare.mockRestore();
      unlinkSpy.mockRestore();
    });

    it('should reject unauthenticated deletion request with 401', async () => {
      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [`csrfToken=${csrfToken}`])
        .set('X-CSRF-Token', csrfToken)
        .send({
          confirmDelete: true,
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(401);
    });

    it('should reject deletion when confirmDelete is not true with 400', async () => {
      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          confirmDelete: false,
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('message', 'Account deletion must be confirmed.');
    });

    it('should reject deletion when current password is wrong with 401', async () => {
      const bcrypt = require('bcryptjs');
      jest.spyOn(bcrypt, 'compare').mockResolvedValue(false);

      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          confirmDelete: true,
          currentPassword: 'wrongPassword',
        });

      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty('message', 'Incorrect current password.');

      bcrypt.compare.mockRestore();
    });

    it('should reject deletion request without valid CSRF token with 403', async () => {
      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .send({
          confirmDelete: true,
          currentPassword: 'currentPassword123',
        });

      expect(response.status).toBe(403);
    });
  });

  describe('Test Suite 9: Comprehensive NoSQL Injection Protection', () => {
    const {
      sanitize,
      validateStrict,
      NoSqlInjectionError,
    } = require('../utils/sanitizeMongoInput');

    describe('Central Sanitization Utility (sanitizeMongoInput.js)', () => {
      it('should recursively strip forbidden operator keys in sanitize mode', () => {
        const payload = {
          email: { $gt: '' },
          password: { $ne: '' },
          nested: {
            $regex: '.*',
            safeField: 'hello',
            array: [{ $where: 'return true' }, { safe: 123 }],
          },
        };
        const cleaned = sanitize(payload);
        expect(cleaned.email).toEqual({});
        expect(cleaned.password).toEqual({});
        expect(cleaned.nested.safeField).toBe('hello');
        expect(cleaned.nested.$regex).toBeUndefined();
        expect(cleaned.nested.array[0].$where).toBeUndefined();
        expect(cleaned.nested.array[1].safe).toBe(123);
      });

      it('should strip prototype pollution keys in sanitize mode', () => {
        const payload = JSON.parse('{"__proto__": {"isAdmin": true}, "name": "Alice"}');
        const cleaned = sanitize(payload);
        expect(cleaned.name).toBe('Alice');
        expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
      });

      it('should throw NoSqlInjectionError in validateStrict mode for $ operators', () => {
        expect(() => {
          validateStrict({ email: { $gt: '' } });
        }).toThrow(NoSqlInjectionError);

        expect(() => {
          validateStrict({ filter: { $expr: { $eq: [1, 1] } } });
        }).toThrow(NoSqlInjectionError);
      });

      it('should throw NoSqlInjectionError in validateStrict mode for prototype pollution', () => {
        const payload = JSON.parse('{"__proto__": {"isAdmin": true}}');
        expect(() => {
          validateStrict(payload);
        }).toThrow(NoSqlInjectionError);
      });

      it('should return valid: false when throw option is false', () => {
        const result = validateStrict({ query: { $where: 'return true' } }, { throw: false });
        expect(result.valid).toBe(false);
        expect(result.key).toBe('$where');
      });
    });

    describe('HTTP Endpoint Protection & Injection Payloads', () => {
      it('should reject payload {"email": {"$gt": ""}, "password": {"$ne": ""}} with 400', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send('{"email": {"$gt": ""}, "password": {"$ne": ""}}');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message', 'Invalid request input.');

        expect(warnSpy).toHaveBeenCalledWith(
          '[SECURITY] NoSQL injection attempt blocked:',
          expect.objectContaining({
            route: '/api/auth/login',
            method: 'POST',
            rejectedKey: '$gt',
          })
        );
        warnSpy.mockRestore();
      });

      it('should reject payload {"email": {"$regex": ".*"}} with 400', async () => {
        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send('{"email": {"$regex": ".*"}, "password": "password123"}');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message', 'Invalid request input.');
      });

      it('should reject payload {"email": {"$where": "return true"}} with 400', async () => {
        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send('{"email": {"$where": "return true"}, "password": "password123"}');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message', 'Invalid request input.');
      });

      it('should reject payload {"filter": {"$expr": {"$eq": [1, 1]}}} with 400', async () => {
        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send('{"filter": {"$expr": {"$eq": [1, 1]}}}');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message', 'Invalid request input.');
      });

      it('should reject payload {"__proto__": {"isAdmin": true}} with 400', async () => {
        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send('{"__proto__": {"isAdmin": true}}');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message', 'Invalid request input.');
      });

      it('should reject query parameter injection with 400', async () => {
        const response = await request(app)
          .get('/api/items?status[$ne]=resolved');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message', 'Invalid request input.');
      });

      it('should enforce validateObjectId and reject non-ObjectId parameter with 400', async () => {
        const response = await request(app)
          .get('/api/items/not-a-valid-objectid-12345');

        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('message');
        expect(response.body.message).toMatch(/Invalid ID/i);
      });

      it('should safely handle search, whitelisted sorting, and pagination on /api/items', async () => {
        Item.find.mockReturnValueOnce({
          select: jest.fn().mockReturnThis(),
          sort: jest.fn().mockReturnThis(),
          skip: jest.fn().mockReturnThis(),
          limit: jest.fn().mockResolvedValue([]),
        });

        const response = await request(app)
          .get('/api/items')
          .query({
            search: 'keys.*+?',
            sortBy: 'title',
            sortOrder: 'asc',
            page: '2',
            limit: '15',
          });

        expect(response.status).toBe(200);
      });
    });
  });

  describe('Test Suite 10: Secure Audit Logging', () => {
    const auditLogger = require('../utils/auditLogger');
    const { stripSensitiveKeys } = require('../utils/auditLogger');

    describe('1. Failed logins and CSRF failures generate audit events', () => {
      it('should log an audit event when a login attempt fails with invalid credentials', async () => {
        User.findOne.mockReturnValueOnce({
          select: jest.fn().mockResolvedValue(null),
        });

        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send({
            email: 'nonexistent@campus.edu',
            password: 'wrongPassword123',
          });

        expect(response.status).toBe(401);
        expect(AuditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'USER_LOGIN_FAILED',
            category: 'AUTH',
            severity: 'WARNING',
            outcome: 'FAILURE',
            statusCode: 401,
            metadata: expect.objectContaining({
              email: 'nonexistent@campus.edu',
            }),
          })
        );
      });

      it('should log an audit event when a CSRF check fails', async () => {
        const response = await request(app)
          .patch('/api/items/507f1f77bcf86cd799439021')
          .set('Cookie', [`token=${userAToken}`]) // Missing CSRF token
          .send({ title: 'New Title' });

        expect(response.status).toBe(403);
        expect(AuditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'CSRF_VALIDATION_FAILED',
            category: 'SECURITY',
            severity: 'WARNING',
            outcome: 'BLOCKED',
            statusCode: 403,
          })
        );
      });
    });

    describe('2. Sensitive keys are stripped from log metadata', () => {
      it('should recursively strip all forbidden credentials and token keys', () => {
        const dirtyMetadata = {
          user: 'test_student',
          password: 'plainTextPassword123!',
          currentPassword: 'oldSecretPassword',
          newPassword: 'newSecretPassword',
          token: 'test-token-placeholder',
          jwt: 'raw.jwt.token',
          csrfToken: 'csrfTokenSecret123',
          cookie: 'session=secret_cookie_val',
          authorization: 'Bearer supersecretjwt',
          secret: 'app_secret_value',
          resetToken: 'rst_349082340',
          verificationToken: 'vtf_349082340',
          nested: {
            password: 'nestedPassword',
            safeNote: 'harmless data',
            arrayData: [
              { jwt: 'token-inside-array', cleanVal: 42 },
            ],
          },
        };

        const cleaned = stripSensitiveKeys(dirtyMetadata);

        expect(cleaned).toEqual({
          user: 'test_student',
          nested: {
            safeNote: 'harmless data',
            arrayData: [{ cleanVal: 42 }],
          },
        });
        expect(cleaned.password).toBeUndefined();
        expect(cleaned.jwt).toBeUndefined();
        expect(cleaned.token).toBeUndefined();
        expect(cleaned.authorization).toBeUndefined();
        expect(cleaned.nested.password).toBeUndefined();
        expect(cleaned.nested.arrayData[0].jwt).toBeUndefined();
      });

      it('should strip sensitive keys when calling auditLogger.log', async () => {
        await auditLogger.log({
          action: 'TEST_EVENT',
          category: 'SECURITY',
          metadata: {
            password: 'secretPassword',
            token: 'jwtToken',
            safeInfo: 'safe',
          },
        });

        expect(AuditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: {
              safeInfo: 'safe',
            },
          })
        );
      });
    });

    describe('3. Main API does not crash if logger fails', () => {
      it('should handle logger database failure gracefully without crashing request', async () => {
        AuditLog.create.mockRejectedValueOnce(new Error('Simulated AuditLog Mongo write failure'));

        const response = await request(app)
          .post('/api/auth/login')
          .set('Content-Type', 'application/json')
          .send({
            email: 'ghost@campus.edu',
            password: 'password123',
          });

        // Request still completes cleanly with 401 instead of crashing with 500
        expect(response.status).toBe(401);
        expect(response.body).toHaveProperty('message', 'Invalid email or password');
      });
    });

    describe('4. Non-admins are blocked from /api/admin/audit-logs', () => {
      it('should reject unauthenticated request with 401', async () => {
        const response = await request(app)
          .get('/api/admin/audit-logs');

        expect(response.status).toBe(401);
        expect(response.body).toHaveProperty('message', 'Not authorized, no token');
      });

      it('should reject non-admin user with 403', async () => {
        const response = await request(app)
          .get('/api/admin/audit-logs')
          .set('Cookie', [userACookie]);

        expect(response.status).toBe(403);
        expect(response.body).toHaveProperty('message', 'Not authorized, admin only');
      });

      it('should allow admin user to access /api/admin/audit-logs with pagination and filters', async () => {
        AuditLog.find.mockReturnValueOnce({
          sort: jest.fn().mockReturnThis(),
          skip: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([
            {
              action: 'ADMIN_LOGIN',
              category: 'ADMIN',
              severity: 'CRITICAL',
              outcome: 'SUCCESS',
            },
          ]),
        });
        AuditLog.countDocuments.mockResolvedValueOnce(1);

        const response = await request(app)
          .get('/api/admin/audit-logs?category=ADMIN&severity=CRITICAL&page=1&limit=10')
          .set('Cookie', [adminCookie]);

        expect(response.status).toBe(200);
        expect(response.body).toHaveProperty('logs');
        expect(response.body).toHaveProperty('total', 1);
        expect(response.body).toHaveProperty('page', 1);
        expect(response.body).toHaveProperty('limit', 10);
      });
    });
  });

  describe('Test Suite 11: Faculty Awaiting Receipt Endpoint', () => {
    const facultyId = '507f1f77bcf86cd799439055';
    const mockFacultyUser = {
      _id: facultyId,
      name: 'Dr. Faculty',
      email: 'faculty@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const facultyToken = jwt.sign(
        { id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 },
        secret,
        { expiresIn: '1h' }
      );
      facultyCookie = `token=${facultyToken}; csrfToken=${csrfToken}`;
    });

    it('should reject unauthenticated request to /api/items/awaiting-receipt with 401', async () => {
      const response = await request(app).get('/api/items/awaiting-receipt');
      expect(response.status).toBe(401);
    });

    it('should reject student request to /api/items/awaiting-receipt with 403', async () => {
      const response = await request(app)
        .get('/api/items/awaiting-receipt')
        .set('Cookie', [userACookie]);
      expect(response.status).toBe(403);
    });

    it('should query only awaiting_confirmation found items for faculty department', async () => {
      const p = Promise.resolve(mockFacultyUser);
      p.select = jest.fn().mockResolvedValue(mockFacultyUser);
      User.findById.mockReturnValueOnce(p);

      const mockItems = [
        {
          _id: '507f1f77bcf86cd799439061',
          title: 'Found Calculator',
          type: 'found',
          custodyStatus: 'awaiting_confirmation',
          custodyLocation: 'CSE Department',
          custodyDepartment: 'CSE Department',
        },
      ];
      const sortMock = jest.fn().mockResolvedValue(mockItems);
      const selectMock = jest.fn().mockReturnValue({ sort: sortMock });
      Item.find.mockReturnValueOnce({ select: selectMock });

      const response = await request(app)
        .get('/api/items/awaiting-receipt')
        .set('Cookie', [facultyCookie]);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(mockItems);
      expect(Item.find).toHaveBeenCalledWith({
        type: 'found',
        custodyStatus: 'awaiting_confirmation',
        status: { $ne: 'resolved' },
        is_resolved: { $ne: true },
        isHidden: { $ne: true },
        $or: [
          { custodyDepartment: 'CSE Department' },
          { custodyLocation: 'CSE Department' },
        ],
      });
      expect(selectMock).toHaveBeenCalledWith(expect.stringContaining('custodyLocation custodyDepartment'));
      expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 });
    });
  });

  describe('Test Suite 12: T13c Hide Rejected Items from Public List', () => {
    it('should reject custodyStatus=rejected query parameter with 400', async () => {
      const response = await request(app).get('/api/items?custodyStatus=rejected');
      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('message', 'Invalid custodyStatus parameter');
    });
  });

  describe('Test Suite 13: T9 Claim Delete and Resubmit Rules', () => {
    const claimId = '507f1f77bcf86cd799439071';
    const ownLostItemId = '507f1f77bcf86cd799439072';
    const otherLostItemId = '507f1f77bcf86cd799439073';
    const foundItemId = '507f1f77bcf86cd799439074';

    const mockClaimQuery = (doc) => ({
      populate: jest.fn().mockResolvedValue(doc),
    });

    it('should allow owner to delete pending claim with retryCount 0', async () => {
      const deleteOne = jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 });
      Claim.findById.mockResolvedValueOnce({
        _id: claimId,
        claimant: userAId,
        status: 'pending',
        retryCount: 0,
        deleteOne,
      });

      const response = await request(app)
        .delete(`/api/claims/${claimId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(200);
      expect(deleteOne).toHaveBeenCalled();
    });

    it('should reject deleting a rejected claim for non-admin with 409', async () => {
      const deleteOne = jest.fn();
      Claim.findById.mockResolvedValueOnce({
        _id: claimId,
        claimant: userAId,
        status: 'rejected',
        retryCount: 0,
        deleteOne,
      });

      const response = await request(app)
        .delete(`/api/claims/${claimId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', 'This claim can no longer be deleted.');
      expect(deleteOne).not.toHaveBeenCalled();
    });

    it('should reject deleting a pending claim with retryCount > 0 for non-admin with 409', async () => {
      const deleteOne = jest.fn();
      Claim.findById.mockResolvedValueOnce({
        _id: claimId,
        claimant: userAId,
        status: 'pending',
        retryCount: 1,
        deleteOne,
      });

      const response = await request(app)
        .delete(`/api/claims/${claimId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', 'This claim can no longer be deleted.');
      expect(deleteOne).not.toHaveBeenCalled();
    });

    it('should allow admin to delete a rejected claim', async () => {
      const deleteOne = jest.fn().mockResolvedValue({ acknowledged: true, deletedCount: 1 });
      Claim.findById.mockResolvedValueOnce({
        _id: claimId,
        claimant: userAId,
        status: 'rejected',
        retryCount: 1,
        deleteOne,
      });

      const response = await request(app)
        .delete(`/api/claims/${claimId}`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(200);
      expect(deleteOne).toHaveBeenCalled();
    });

    it('should reject resubmitting a non-rejected claim for non-admin with 409', async () => {
      const save = jest.fn();
      Claim.findById.mockReturnValueOnce(
        mockClaimQuery({
          _id: claimId,
          claimant: userAId,
          itemId: { _id: foundItemId, custodyStatus: 'department_received' },
          lostItemId: ownLostItemId,
          status: 'pending',
          retryCount: 0,
          isPermanentlyRejected: false,
          save,
        })
      );

      const response = await request(app)
        .patch(`/api/claims/${claimId}/resubmit`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ lostItemId: ownLostItemId });

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', 'Only a rejected claim can be resubmitted.');
      expect(save).not.toHaveBeenCalled();
    });

    it('should reject resubmitting with another user lost report with 400', async () => {
      const save = jest.fn();
      Item.findByIdAndUpdate = jest.fn();
      Claim.findById.mockReturnValueOnce(
        mockClaimQuery({
          _id: claimId,
          claimant: userAId,
          itemId: { _id: foundItemId, custodyStatus: 'department_received' },
          lostItemId: ownLostItemId,
          status: 'rejected',
          retryCount: 0,
          isPermanentlyRejected: false,
          save,
        })
      );
      Item.findById.mockResolvedValueOnce({
        _id: otherLostItemId,
        postedBy: userBId,
        type: 'lost',
        status: 'pending',
        is_resolved: false,
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/resubmit`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ lostItemId: otherLostItemId });

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('message', 'Select one of your own open lost reports.');
      expect(Item.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('should allow resubmitting a rejected claim with own open hidden lost report', async () => {
      const save = jest.fn().mockResolvedValue(true);
      Item.findByIdAndUpdate = jest.fn().mockResolvedValue(true);
      Claim.findById.mockReturnValueOnce(
        mockClaimQuery({
          _id: claimId,
          claimant: userAId,
          itemId: { _id: foundItemId, custodyStatus: 'department_received' },
          lostItemId: ownLostItemId,
          status: 'rejected',
          retryCount: 0,
          isPermanentlyRejected: false,
          save,
        })
      );
      Item.findById.mockResolvedValueOnce({
        _id: ownLostItemId,
        postedBy: userAId,
        type: 'lost',
        status: 'pending',
        is_resolved: false,
        isHidden: true,
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/resubmit`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ reasonText: 'Added extra details' });

      expect(response.status).toBe(200);
      expect(Item.findByIdAndUpdate).toHaveBeenCalledWith(ownLostItemId, { isHidden: false });
      expect(save).toHaveBeenCalled();
    });
  });

  describe('Test Suite 14: T10 Lock Items That Others Depend On', () => {
    const lockedItemId = '507f1f77bcf86cd799439081';
    const expectedMsg =
      'This item can no longer be edited or deleted because a claim or department record depends on it.';

    it('should block non-admin updateItem when custodyStatus is department_received with 409', async () => {
      const save = jest.fn();
      Item.findById.mockResolvedValueOnce({
        _id: lockedItemId,
        postedBy: userAId,
        type: 'found',
        status: 'pending',
        is_resolved: false,
        isDisputed: false,
        custodyStatus: 'department_received',
        save,
      });

      const response = await request(app)
        .patch(`/api/items/${lockedItemId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ title: 'Updated Title' });

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', expectedMsg);
      expect(save).not.toHaveBeenCalled();
    });

    it('should block non-admin deleteItem when a claim exists with itemId with 409', async () => {
      const deleteOne = jest.fn();
      Item.findById.mockResolvedValueOnce({
        _id: lockedItemId,
        postedBy: userAId,
        type: 'found',
        status: 'pending',
        is_resolved: false,
        isDisputed: false,
        custodyStatus: 'awaiting_confirmation',
        deleteOne,
      });
      Claim.exists.mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439082' });

      const response = await request(app)
        .delete(`/api/items/${lockedItemId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', expectedMsg);
      expect(deleteOne).not.toHaveBeenCalled();
    });

    it('should block non-admin deleteItem when a pending/approved claim exists with lostItemId with 409', async () => {
      const deleteOne = jest.fn();
      Item.findById.mockResolvedValueOnce({
        _id: lockedItemId,
        postedBy: userAId,
        type: 'lost',
        status: 'pending',
        is_resolved: false,
        isDisputed: false,
        custodyStatus: 'not_handed_over',
        deleteOne,
      });
      Claim.exists
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439083' });

      const response = await request(app)
        .delete(`/api/items/${lockedItemId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', expectedMsg);
      expect(deleteOne).not.toHaveBeenCalled();
    });

    it('should allow admin to update a locked item', async () => {
      const save = jest.fn().mockResolvedValue(true);
      Item.findById.mockResolvedValueOnce({
        _id: lockedItemId,
        postedBy: userAId,
        type: 'found',
        status: 'resolved',
        is_resolved: true,
        isDisputed: true,
        custodyStatus: 'returned',
        save,
      });

      const response = await request(app)
        .patch(`/api/items/${lockedItemId}`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ title: 'Admin Updated' });

      expect(response.status).toBe(200);
      expect(save).toHaveBeenCalled();
    });
  });

  describe('Test Suite 15: T11 Confirm / Deny Receipt State Check', () => {
    const targetItemId = '507f1f77bcf86cd799439091';
    const facultyId = '507f1f77bcf86cd799439092';
    const mockFacultyUser = {
      _id: facultyId,
      name: 'Dr. Faculty',
      email: 'faculty2@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const facultyToken = jwt.sign(
        { id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 },
        secret,
        { expiresIn: '1h' }
      );
      facultyCookie = `token=${facultyToken}; csrfToken=${csrfToken}`;
    });

    const mockFacultyLookup = () => {
      const p = Promise.resolve(mockFacultyUser);
      p.select = jest.fn().mockResolvedValue(mockFacultyUser);
      User.findById.mockReturnValueOnce(p);
    };

    it('should reject confirm-receipt for a lost item with 409', async () => {
      mockFacultyLookup();
      const save = jest.fn();
      Item.findById.mockResolvedValueOnce({
        _id: targetItemId,
        type: 'lost',
        custodyStatus: 'awaiting_confirmation',
        save,
      });

      const response = await request(app)
        .patch(`/api/items/${targetItemId}/confirm-receipt`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', 'This item is not awaiting confirmation.');
      expect(save).not.toHaveBeenCalled();
    });

    it('should reject deny-receipt when custodyStatus is not awaiting_confirmation with 409', async () => {
      mockFacultyLookup();
      const save = jest.fn();
      Item.findById.mockResolvedValueOnce({
        _id: targetItemId,
        type: 'found',
        custodyStatus: 'department_received',
        save,
      });

      const response = await request(app)
        .patch(`/api/items/${targetItemId}/deny-receipt`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', 'This item is not awaiting confirmation.');
      expect(save).not.toHaveBeenCalled();
    });

    it('should allow confirm-receipt for found item with awaiting_confirmation', async () => {
      mockFacultyLookup();
      const save = jest.fn().mockResolvedValue(true);
      const itemDoc = {
        _id: targetItemId,
        title: 'Found Watch',
        postedBy: userAId,
        type: 'found',
        custodyStatus: 'awaiting_confirmation',
        save,
      };
      Item.findById.mockResolvedValueOnce(itemDoc);

      const response = await request(app)
        .patch(`/api/items/${targetItemId}/confirm-receipt`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(200);
      expect(itemDoc.custodyStatus).toBe('department_received');
      expect(save).toHaveBeenCalled();
    });
  });

  describe('Test Suite 16: T16 Ordered Creates in Transactions', () => {
    const claimId = '507f1f77bcf86cd799439095';
    const foundItemId = '507f1f77bcf86cd799439096';
    const lostItemId = '507f1f77bcf86cd799439097';
    const facultyId = '507f1f77bcf86cd799439098';
    const mockFacultyUser = {
      _id: facultyId,
      name: 'Dr. Faculty',
      email: 'faculty3@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const facultyToken = jwt.sign(
        { id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 },
        secret,
        { expiresIn: '1h' }
      );
      facultyCookie = `token=${facultyToken}; csrfToken=${csrfToken}`;
    });

    it('should pass ordered: true to Activity.create when faculty approves a claim', async () => {
      const p = Promise.resolve(mockFacultyUser);
      p.select = jest.fn().mockResolvedValue(mockFacultyUser);
      User.findById.mockReturnValueOnce(p);

      const claimDoc = {
        _id: claimId,
        status: 'pending',
        department: 'CSE Department',
        claimant: { _id: userAId, name: 'Alice Student', email: 'alice@campus.edu' },
        itemId: { _id: foundItemId, title: 'Found Laptop', category: 'Electronics', custodyStatus: 'department_received' },
        lostItemId: { _id: lostItemId, title: 'Lost Laptop' },
        save: jest.fn().mockResolvedValue(true),
      };

      const chain = {
        populate: jest.fn().mockReturnThis(),
        session: jest.fn().mockResolvedValue(claimDoc),
      };
      Claim.findById.mockReturnValueOnce(chain);
      Item.findByIdAndUpdate = jest.fn().mockResolvedValue({});
      Claim.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/approve`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({
          verificationMethod: 'Student ID Card',
          verificationNotes: 'Matched serial number',
        });

      expect(response.status).toBe(200);
      expect(Activity.create).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          session: mongoose.mockSessionInstance,
          ordered: true,
        })
      );
    });
  });

  describe('Test Suite 17: T17 Two-Step Return', () => {
    const claimId = '507f1f77bcf86cd799439101';
    const foundItemId = '507f1f77bcf86cd799439102';
    const lostItemId = '507f1f77bcf86cd799439103';
    const facultyId = '507f1f77bcf86cd799439104';
    const mockFacultyUser = {
      _id: facultyId,
      name: 'Dr. Faculty',
      email: 'faculty4@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;
    let adminPanelCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const facultyToken = jwt.sign(
        { id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 },
        secret,
        { expiresIn: '1h' }
      );
      facultyCookie = `token=${facultyToken}; csrfToken=${csrfToken}`;
      const adminPanelToken = jwt.sign(
        { email: 'admin@campus.edu', role: 'admin', isAdmin: true },
        secret,
        { expiresIn: '1h' }
      );
      adminPanelCookie = `token=${adminPanelToken}; csrfToken=${csrfToken}`;
    });

    const mockFacultyLookup = () => {
      const p = Promise.resolve(mockFacultyUser);
      p.select = jest.fn().mockResolvedValue(mockFacultyUser);
      User.findById.mockReturnValueOnce(p);
    };

    it('should set awaiting_pickup and not returned on faculty approval', async () => {
      mockFacultyLookup();
      const claimDoc = {
        _id: claimId,
        status: 'pending',
        department: 'CSE Department',
        claimant: { _id: userAId, name: 'Alice Student', email: 'alice@campus.edu' },
        itemId: { _id: foundItemId, title: 'Found Tablet', category: 'Electronics', custodyStatus: 'department_received' },
        lostItemId: { _id: lostItemId, title: 'Lost Tablet' },
        save: jest.fn().mockResolvedValue(true),
      };
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        session: jest.fn().mockResolvedValue(claimDoc),
      });
      Item.findByIdAndUpdate = jest.fn().mockResolvedValue({});
      Claim.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/approve`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ verificationMethod: 'ID Card', verificationNotes: 'Verified' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('message', 'Claim approved. The item is ready for collection.');
      expect(Item.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(Item.findByIdAndUpdate).toHaveBeenCalledWith(
        foundItemId,
        { custodyStatus: 'awaiting_pickup' },
        { session: mongoose.mockSessionInstance }
      );
    });

    it('should return 404 on removed admin panel claim approve route', async () => {
      const response = await request(app)
        .patch(`/api/admin/claims/${claimId}/approve`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(404);
    });

    it('should return 404 on removed admin mark-handed-over route for non-admin', async () => {
      const response = await request(app)
        .patch(`/api/admin/claims/${claimId}/mark-handed-over`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(404);
    });

    it('should return 404 on removed admin mark-handed-over route for admin', async () => {
      const response = await request(app)
        .patch(`/api/admin/claims/${claimId}/mark-handed-over`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(404);
    });

    it('should reject student on faculty mark-handed-over with 403', async () => {
      const response = await request(app)
        .patch(`/api/claims/${claimId}/mark-handed-over`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
    });

    it('should reject faculty mark-handed-over for wrong department with 403', async () => {
      mockFacultyLookup();
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        session: jest.fn().mockResolvedValue({
          _id: claimId,
          status: 'approved',
          department: 'Other Department',
          itemId: { _id: foundItemId, custodyStatus: 'awaiting_pickup' },
        }),
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/mark-handed-over`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
    });

    it('should reject faculty mark-handed-over when item is not awaiting_pickup with 409', async () => {
      mockFacultyLookup();
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        session: jest.fn().mockResolvedValue({
          _id: claimId,
          status: 'approved',
          department: 'CSE Department',
          itemId: { _id: foundItemId, custodyStatus: 'department_received' },
        }),
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/mark-handed-over`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
    });

    it('should allow faculty mark-handed-over for matching department and awaiting_pickup item', async () => {
      mockFacultyLookup();
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        session: jest.fn().mockResolvedValue({
          _id: claimId,
          status: 'approved',
          department: 'CSE Department',
          verificationMethod: 'ID Card',
          verificationNotes: 'Checked',
          claimant: { _id: userAId, name: 'Alice Student', email: 'alice@campus.edu' },
          itemId: { _id: foundItemId, title: 'Found Bag', category: 'Bag / Backpack', custodyStatus: 'awaiting_pickup' },
          lostItemId: { _id: lostItemId, title: 'Lost Bag' },
        }),
      });
      Item.findByIdAndUpdate = jest.fn().mockResolvedValue({});
      Claim.findByIdAndUpdate = jest.fn().mockResolvedValue({});

      const response = await request(app)
        .patch(`/api/claims/${claimId}/mark-handed-over`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(200);
      expect(Item.findByIdAndUpdate).toHaveBeenCalledWith(
        foundItemId,
        expect.objectContaining({ status: 'resolved', is_resolved: true, custodyStatus: 'returned' }),
        { session: mongoose.mockSessionInstance }
      );
      expect(Activity.create).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ type: 'item_resolved' })]),
        expect.objectContaining({ session: mongoose.mockSessionInstance, ordered: true })
      );
    });

    it('should refuse new claim on an awaiting_pickup item with 409', async () => {
      Item.findById.mockResolvedValueOnce({
        _id: foundItemId,
        type: 'found',
        status: 'pending',
        is_resolved: false,
        custodyStatus: 'awaiting_pickup',
        postedBy: userBId,
      });

      const response = await request(app)
        .post(`/api/claims/${foundItemId}`)
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('message', 'This item is already approved for another student.');
    });
  });

  describe('Test Suite 18: T17b Collection Place and Stuck Item Fix', () => {
    const foundItemId = '507f1f77bcf86cd799439111';
    const claimId = '507f1f77bcf86cd799439112';

    it('should return collectFrom to the approved claimant on getClaimStatus for awaiting_pickup item', async () => {
      Item.findById.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: foundItemId,
          type: 'found',
          custodyStatus: 'awaiting_pickup',
          custodyDepartment: 'CSE Department',
          custodyLocation: 'Block A',
        }),
      });
      Claim.findOne.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: claimId,
          status: 'approved',
          claimant: userAId,
          itemId: foundItemId,
        }),
      });
      Activity.findOne = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(null),
      });

      const response = await request(app)
        .get(`/api/claims/item/${foundItemId}/status`)
        .set('Cookie', [userACookie]);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('collectFrom', 'CSE Department');
    });

    it('should not return collectFrom to another student on getClaimStatus', async () => {
      Item.findById.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: foundItemId,
          type: 'found',
          custodyStatus: 'awaiting_pickup',
          custodyDepartment: 'CSE Department',
          custodyLocation: 'Block A',
        }),
      });
      Claim.findOne.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(null),
      });

      const response = await request(app)
        .get(`/api/claims/item/${foundItemId}/status`)
        .set('Cookie', [userBCookie]);

      expect(response.status).toBe(200);
      expect(response.body.collectFrom).toBeUndefined();
    });

    it('should include collectFrom and omit custody fields on itemId in getMyClaims', async () => {
      Claim.find.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: claimId,
            status: 'approved',
            itemId: {
              _id: foundItemId,
              title: 'Found Calculator',
              custodyStatus: 'awaiting_pickup',
              custodyDepartment: 'ECE Department',
              custodyLocation: 'Block B',
            },
          },
          {
            _id: '507f1f77bcf86cd799439113',
            status: 'pending',
            itemId: {
              _id: '507f1f77bcf86cd799439114',
              title: 'Found Pen',
              custodyStatus: 'department_received',
              custodyDepartment: 'ME Department',
              custodyLocation: 'Block C',
            },
          },
        ]),
      });

      const response = await request(app)
        .get('/api/claims/my-claims')
        .set('Cookie', [userACookie]);

      expect(response.status).toBe(200);
      expect(response.body[0].collectFrom).toBe('ECE Department');
      expect(response.body[0].itemId.custodyDepartment).toBeUndefined();
      expect(response.body[0].itemId.custodyLocation).toBeUndefined();
      expect(response.body[1].collectFrom).toBeUndefined();
      expect(response.body[1].itemId.custodyDepartment).toBeUndefined();
      expect(response.body[1].itemId.custodyLocation).toBeUndefined();
    });

    it('should reset awaiting_pickup items back to department_received when claimant deletes account', async () => {
      const bcrypt = require('bcryptjs');
      const spyCompare = jest.spyOn(bcrypt, 'compare').mockResolvedValueOnce(true);

      Item.find.mockReturnValueOnce({ session: jest.fn().mockResolvedValue([]) });
      Claim.find.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue([{ _id: claimId, itemId: foundItemId }]),
      });
      Item.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
      Claim.deleteMany.mockResolvedValue({ deletedCount: 1 });
      Dispute.find.mockReturnValueOnce({ session: jest.fn().mockResolvedValue([]) });
      Notification.deleteMany.mockResolvedValue({ deletedCount: 0 });
      Activity.updateMany.mockResolvedValue({ modifiedCount: 0 });
      Item.deleteMany.mockResolvedValue({ deletedCount: 0 });

      const response = await request(app)
        .delete('/api/users/me')
        .set('Cookie', [userACookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ currentPassword: 'correctpassword', confirmDelete: true });

      spyCompare.mockRestore();

      expect(response.status).toBe(200);
      expect(Item.updateMany).toHaveBeenCalledWith(
        { _id: { $in: [foundItemId] }, type: 'found', custodyStatus: 'awaiting_pickup' },
        { $set: { custodyStatus: 'department_received' } },
        { session: mongoose.mockSessionInstance }
      );
      expect(Item.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        Claim.deleteMany.mock.invocationCallOrder[0]
      );
    });
  });

  describe('Test Suite 19: T18 Faculty-Only Claim Decisions', () => {
    const claimId = '507f1f77bcf86cd799439121';
    const foundItemId = '507f1f77bcf86cd799439122';
    const facultyId = '507f1f77bcf86cd799439123';
    const mockFacultyUser = {
      _id: facultyId,
      name: 'Dr. Faculty',
      email: 'faculty5@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;
    let adminPanelCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const facultyToken = jwt.sign(
        { id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 },
        secret,
        { expiresIn: '1h' }
      );
      facultyCookie = `token=${facultyToken}; csrfToken=${csrfToken}`;
      const adminPanelToken = jwt.sign(
        { email: 'admin@campus.edu', role: 'admin', isAdmin: true },
        secret,
        { expiresIn: '1h' }
      );
      adminPanelCookie = `token=${adminPanelToken}; csrfToken=${csrfToken}`;
    });

    const mockFacultyLookup = () => {
      const p = Promise.resolve(mockFacultyUser);
      p.select = jest.fn().mockResolvedValue(mockFacultyUser);
      User.findById.mockReturnValueOnce(p);
    };

    it('should return 404 on admin claim reject route', async () => {
      const response = await request(app)
        .patch(`/api/admin/claims/${claimId}/reject`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(404);
    });

    it('should reject admin role on /api/claims/:id/approve with 403', async () => {
      const response = await request(app)
        .patch(`/api/claims/${claimId}/approve`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ verificationMethod: 'ID Card', verificationNotes: 'Checked' });

      expect(response.status).toBe(403);
    });

    it('should reject admin role on /api/claims/:id/reject with 403', async () => {
      const response = await request(app)
        .patch(`/api/claims/${claimId}/reject`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
    });

    it('should reject faculty from another department on approveClaim with 403', async () => {
      mockFacultyLookup();
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        session: jest.fn().mockResolvedValue({
          _id: claimId,
          status: 'pending',
          department: 'ME Department',
          itemId: { _id: foundItemId, custodyStatus: 'department_received' },
        }),
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/approve`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ verificationMethod: 'ID Card', verificationNotes: 'Checked' });

      expect(response.status).toBe(403);
    });

    it('should reject faculty from another department on rejectClaim with 403', async () => {
      mockFacultyLookup();
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnThis(),
        then: undefined,
      });
      // Replace with proper two-populate chain
      Claim.findById.mockReset();
      const claimPromise = Promise.resolve({
        _id: claimId,
        status: 'pending',
        department: 'ME Department',
        itemId: { _id: foundItemId, title: 'Found Book' },
      });
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue(claimPromise),
        }),
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/reject`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
    });

    it('should allow faculty from matching department to reject a pending claim', async () => {
      mockFacultyLookup();
      const claimDoc = {
        _id: claimId,
        status: 'pending',
        department: 'CSE Department',
        claimant: { _id: userAId, name: 'Alice Student', email: 'alice@campus.edu' },
        itemId: { _id: foundItemId, title: 'Found Book' },
        lostItemId: null,
        set: jest.fn(),
        save: jest.fn().mockResolvedValue(true),
      };
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockResolvedValue(claimDoc),
        }),
      });

      const response = await request(app)
        .patch(`/api/claims/${claimId}/reject`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ reason: 'Insufficient proof' });

      expect(response.status).toBe(200);
      expect(claimDoc.status).toBe('rejected');
      expect(claimDoc.save).toHaveBeenCalled();
    });
  });

  describe('Test Suite 20: T19 Admin Cannot Hand Over', () => {
    const itemId = '507f1f77bcf86cd799439131';
    const facultyId = '507f1f77bcf86cd799439132';
    const mockFacultyUser = {
      _id: facultyId,
      name: 'Dr. Faculty',
      email: 'faculty6@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;
    let adminPanelCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const facultyToken = jwt.sign(
        { id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 },
        secret,
        { expiresIn: '1h' }
      );
      facultyCookie = `token=${facultyToken}; csrfToken=${csrfToken}`;
      const adminPanelToken = jwt.sign(
        { email: 'admin@campus.edu', role: 'admin', isAdmin: true },
        secret,
        { expiresIn: '1h' }
      );
      adminPanelCookie = `token=${adminPanelToken}; csrfToken=${csrfToken}`;
    });

    it('should return 404 on removed admin panel item handover route', async () => {
      const response = await request(app)
        .patch(`/api/admin/items/${itemId}/handover`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(404);
    });

    it('should reject admin role on PATCH /api/items/:id/handover with 403', async () => {
      const response = await request(app)
        .patch(`/api/items/${itemId}/handover`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
    });

    it('should reject admin role on POST /api/items/:id/handover with 403', async () => {
      const response = await request(app)
        .post(`/api/items/${itemId}/handover`)
        .set('Cookie', [adminCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(response.status).toBe(403);
    });

    it('should allow faculty on PATCH /api/items/:id/handover', async () => {
      const p = Promise.resolve(mockFacultyUser);
      p.select = jest.fn().mockResolvedValue(mockFacultyUser);
      User.findById.mockReturnValueOnce(p);

      const itemDoc = {
        _id: itemId,
        title: 'Found Umbrella',
        custodyStatus: 'ready_for_pickup',
        custodyDepartment: 'CSE Department',
        save: jest.fn().mockResolvedValue(true),
      };
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue(itemDoc),
      });
      Dispute.findOne.mockReturnValueOnce({
        sort: jest.fn().mockReturnValue({
          session: jest.fn().mockResolvedValue({
            _id: '507f1f77bcf86cd799439139',
            itemId,
            challengerId: '507f1f77bcf86cd799439138',
            currentOwnerId: '507f1f77bcf86cd799439137',
            status: 'ready_for_pickup',
          }),
        }),
      });
      Claim.findOne
        .mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) })
        .mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) })
        .mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) });
      Activity.create.mockResolvedValueOnce([{}]);
      Notification.create.mockResolvedValueOnce([{}]);

      const response = await request(app)
        .patch(`/api/items/${itemId}/handover`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ verificationNotes: 'ID checked' });

      expect(response.status).toBe(200);
      expect(itemDoc.custodyStatus).toBe('returned');
      expect(itemDoc.save).toHaveBeenCalled();
    });
  });

  describe('Test Suite 21: T12a Dispute Window and Eligibility', () => {
    const itemId = '507f1f77bcf86cd799439141';
    const finderId = '507f1f77bcf86cd799439142';
    const claimantId = '507f1f77bcf86cd799439143';
    const otherId = '507f1f77bcf86cd799439144';

    const mockFinder = {
      _id: finderId,
      name: 'Finder User',
      email: 'finder12a@campus.edu',
      role: 'user',
      tokenVersion: 0,
      isVerified: true,
    };
    const mockClaimant = {
      _id: claimantId,
      name: 'Claimant User',
      email: 'claimant12a@campus.edu',
      role: 'user',
      tokenVersion: 0,
      isVerified: true,
    };
    const mockOther = {
      _id: otherId,
      name: 'Other User',
      email: 'other12a@campus.edu',
      role: 'user',
      tokenVersion: 0,
      isVerified: true,
    };

    let finderCookie;
    let claimantCookie;
    let otherCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      finderCookie = `token=${jwt.sign({ id: finderId, userId: finderId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
      claimantCookie = `token=${jwt.sign({ id: claimantId, userId: claimantId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
      otherCookie = `token=${jwt.sign({ id: otherId, userId: otherId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
    });

    const mockAuthUser = (user) => {
      const p = Promise.resolve(user);
      p.select = jest.fn().mockResolvedValue(user);
      User.findById.mockReturnValueOnce(p);
    };

    const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    it('POST /api/disputes refuses after 7 days', async () => {
      mockAuthUser(mockOther);
      const itemDoc = {
        _id: itemId,
        title: 'Returned Bottle',
        custodyStatus: 'returned',
        status: 'resolved',
        postedBy: finderId,
        handoverDate: daysAgo(8),
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [otherCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Mine' });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('The 7-day dispute window has closed.');
    });

    it('POST /api/disputes refuses when handoverDate is missing', async () => {
      mockAuthUser(mockOther);
      const itemDoc = {
        _id: itemId,
        title: 'Returned Bottle',
        custodyStatus: 'returned',
        status: 'resolved',
        postedBy: finderId,
        handoverDate: null,
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [otherCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Mine' });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('The 7-day dispute window has closed.');
    });

    it('POST /api/disputes refuses the finder', async () => {
      mockAuthUser(mockFinder);
      const itemDoc = {
        _id: itemId,
        title: 'Returned Bottle',
        custodyStatus: 'returned',
        status: 'resolved',
        postedBy: finderId,
        handoverDate: daysAgo(2),
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [finderCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Finder dispute' });

      expect(res.status).toBe(403);
    });

    it('POST /api/disputes refuses the approved claimant', async () => {
      mockAuthUser(mockClaimant);
      const itemDoc = {
        _id: itemId,
        title: 'Returned Bottle',
        custodyStatus: 'returned',
        status: 'resolved',
        postedBy: finderId,
        handoverDate: daysAgo(2),
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });
      Claim.findOne.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({ _id: 'c1', itemId, status: 'approved', claimant: claimantId }),
      });

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [claimantCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Own handover' });

      expect(res.status).toBe(400);
    });

    it('POST /api/items/:id/dispute is removed and returns 404', async () => {
      const res = await request(app)
        .post(`/api/items/${itemId}/dispute`)
        .set('Cookie', [otherCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ reason: 'Removed route' });

      expect(res.status).toBe(404);
    });

    it('GET /api/items/:id returns canDispute according to eligibility and hides handoverDate', async () => {
      const makeReturnedItem = (handoverDate) => ({
        _id: itemId,
        title: 'Returned Keys',
        description: 'Keychain',
        category: 'Keys',
        type: 'found',
        location: 'Library',
        date_occurred: new Date(),
        status: 'resolved',
        is_resolved: true,
        custodyStatus: 'returned',
        isDisputed: false,
        postedBy: finderId,
        handoverDate,
        toObject() { return { ...this }; },
      });

      // Unauthenticated -> canDispute false, no handoverDate
      Item.findById.mockResolvedValueOnce(makeReturnedItem(daysAgo(2)));
      const anonRes = await request(app).get(`/api/items/${itemId}`);
      expect(anonRes.status).toBe(200);
      expect(anonRes.body.canDispute).toBe(false);
      expect(anonRes.body.handoverDate).toBeUndefined();

      // Eligible user within 7 days -> canDispute true, no handoverDate
      mockAuthUser(mockOther);
      Item.findById.mockResolvedValueOnce(makeReturnedItem(daysAgo(2)));
      Claim.findOne.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ claimant: claimantId }),
        }),
      });
      const eligibleRes = await request(app)
        .get(`/api/items/${itemId}`)
        .set('Cookie', [otherCookie]);
      expect(eligibleRes.status).toBe(200);
      expect(eligibleRes.body.canDispute).toBe(true);
      expect(eligibleRes.body.handoverDate).toBeUndefined();

      // Expired window -> canDispute false
      mockAuthUser(mockOther);
      Item.findById.mockResolvedValueOnce(makeReturnedItem(daysAgo(10)));
      const expiredRes = await request(app)
        .get(`/api/items/${itemId}`)
        .set('Cookie', [otherCookie]);
      expect(expiredRes.status).toBe(200);
      expect(expiredRes.body.canDispute).toBe(false);
    });

    it('GET /api/claims/recently-returned uses 7-day handoverDate, sets canDispute, omits handoverDate', async () => {
      mockAuthUser(mockOther);
      const recentClaim = {
        _id: 'c-recent',
        status: 'approved',
        claimant: { _id: claimantId, name: 'Claimant User' },
        itemId: {
          _id: itemId,
          title: 'Recent Item',
          custodyStatus: 'returned',
          isDisputed: false,
          postedBy: finderId,
          handoverDate: daysAgo(5),
        },
      };
      const oldClaim = {
        _id: 'c-old',
        status: 'approved',
        claimant: { _id: claimantId, name: 'Claimant User' },
        itemId: {
          _id: '507f1f77bcf86cd799439149',
          title: 'Old Item',
          custodyStatus: 'returned',
          isDisputed: false,
          postedBy: finderId,
          handoverDate: daysAgo(9),
        },
      };
      const queryChain = {
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([recentClaim, oldClaim]),
      };
      Claim.find.mockReturnValueOnce(queryChain);

      const res = await request(app)
        .get('/api/claims/recently-returned')
        .set('Cookie', [otherCookie]);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0]._id).toBe('c-recent');
      expect(res.body[0].canDispute).toBe(true);
      expect(res.body[0].itemId.handoverDate).toBeUndefined();
    });
  });

  describe('Test Suite 22: T12b Dispute State Checks and Single Endpoint', () => {
    const disputeId = '507f1f77bcf86cd799439151';
    const itemId = '507f1f77bcf86cd799439152';
    const challengerId = '507f1f77bcf86cd799439153';
    const ownerId = '507f1f77bcf86cd799439154';

    let adminPanelCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      const adminPanelToken = jwt.sign(
        { email: 'admin@campus.edu', role: 'admin', isAdmin: true },
        secret,
        { expiresIn: '1h' }
      );
      adminPanelCookie = `token=${adminPanelToken}; csrfToken=${csrfToken}`;
    });

    const mockDisputeFindById = (doc) => {
      Dispute.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
              session: jest.fn().mockResolvedValue(doc),
            }),
          }),
        }),
      });
    };

    it('resolveDispute refuses non-pending dispute with 409', async () => {
      mockDisputeFindById({
        _id: disputeId,
        status: 'rejected',
        itemId: { _id: itemId },
      });

      const res = await request(app)
        .patch(`/api/disputes/${disputeId}/resolve`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ action: 'approve' });

      expect(res.status).toBe(409);
    });

    it('resolveDispute approve refuses when item is not returned with 409', async () => {
      mockDisputeFindById({
        _id: disputeId,
        status: 'pending',
        itemId: { _id: itemId },
      });
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({
          _id: itemId,
          title: 'Bag',
          custodyStatus: 'recall_pending',
        }),
      });

      const res = await request(app)
        .patch(`/api/disputes/${disputeId}/resolve`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ action: 'approve' });

      expect(res.status).toBe(409);
    });

    it('resolveDispute approve saves in transaction with ordered: true creates', async () => {
      const disputeDoc = {
        _id: disputeId,
        status: 'pending',
        itemId: { _id: itemId },
        challengerId: { _id: challengerId, name: 'Challenger', email: 'c@campus.edu' },
        currentOwnerId: { _id: ownerId, name: 'Owner', email: 'o@campus.edu' },
        save: jest.fn().mockResolvedValue(true),
      };
      const itemDoc = {
        _id: itemId,
        title: 'Backpack',
        custodyStatus: 'returned',
        isDisputed: true,
        save: jest.fn().mockResolvedValue(true),
      };

      mockDisputeFindById(disputeDoc);
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });
      Activity.create.mockClear();
      Activity.create.mockResolvedValueOnce([{}]);
      Notification.create.mockClear();
      Notification.create.mockResolvedValueOnce([{}]);

      const res = await request(app)
        .patch(`/api/disputes/${disputeId}/resolve`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ action: 'approve', adminNotes: 'Valid proof' });

      expect(res.status).toBe(200);
      expect(disputeDoc.status).toBe('recall_pending');
      expect(itemDoc.custodyStatus).toBe('recall_pending');
      expect(disputeDoc.save).toHaveBeenCalledWith(expect.objectContaining({ session: expect.anything() }));
      expect(itemDoc.save).toHaveBeenCalledWith(expect.objectContaining({ session: expect.anything() }));
      expect(Activity.create).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ session: expect.anything(), ordered: true })
      );
      expect(Notification.create).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ session: expect.anything(), ordered: true })
      );
    });

    it('admin closeDispute refuses recall_pending and ready_for_pickup with 409', async () => {
      for (const status of ['recall_pending', 'ready_for_pickup']) {
        Item.findById.mockReturnValueOnce({
          populate: jest.fn().mockResolvedValue({
            _id: itemId,
            title: 'Laptop',
            custodyStatus: status,
          }),
        });

        const res = await request(app)
          .patch(`/api/admin/items/${itemId}/close-dispute`)
          .set('Cookie', [adminPanelCookie])
          .set('X-CSRF-Token', csrfToken);

        expect(res.status).toBe(409);
      }
    });

    it('admin closeDispute rejects pending disputes for the item', async () => {
      const itemDoc = {
        _id: itemId,
        title: 'Jacket',
        custodyStatus: 'returned',
        isDisputed: true,
        handoverDate: new Date(),
        save: jest.fn().mockResolvedValue(true),
      };
      Item.findById.mockReturnValueOnce({
        populate: jest.fn().mockResolvedValue(itemDoc),
      });
      Dispute.updateMany.mockClear();
      Dispute.updateMany.mockResolvedValueOnce({ modifiedCount: 1 });
      Activity.create.mockResolvedValueOnce({});

      const res = await request(app)
        .patch(`/api/admin/items/${itemId}/close-dispute`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(res.status).toBe(200);
      expect(itemDoc.isDisputed).toBe(false);
      expect(Dispute.updateMany).toHaveBeenCalledWith(
        { itemId: itemDoc._id, status: 'pending' },
        { $set: { status: 'rejected' } }
      );
    });
  });

  describe('Test Suite 23: T12c Handover Requires Resolved Dispute and Admin-Only Disputes', () => {
    const itemId = '507f1f77bcf86cd799439161';
    const disputeId = '507f1f77bcf86cd799439162';
    const claimId = '507f1f77bcf86cd799439163';
    const facultyId = '507f1f77bcf86cd799439164';
    const challengerId = '507f1f77bcf86cd799439165';
    const spoofId = '507f1f77bcf86cd799439166';
    const ownerId = '507f1f77bcf86cd799439167';
    const studentId = '507f1f77bcf86cd799439168';

    const mockFaculty = {
      _id: facultyId,
      name: 'Faculty CSE',
      email: 'faculty12c@campus.edu',
      role: 'faculty',
      department: 'CSE Department',
      tokenVersion: 0,
      isVerified: true,
    };
    const mockStudent = {
      _id: studentId,
      name: 'Student User',
      email: 'student12c@campus.edu',
      role: 'user',
      tokenVersion: 0,
      isVerified: true,
    };

    let facultyCookie;
    let studentCookie;
    let adminPanelCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      facultyCookie = `token=${jwt.sign({ id: facultyId, userId: facultyId, role: 'faculty', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
      studentCookie = `token=${jwt.sign({ id: studentId, userId: studentId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
      adminPanelCookie = `token=${jwt.sign({ email: 'admin@campus.edu', role: 'admin', isAdmin: true }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
    });

    const mockAuthUser = (user) => {
      const p = Promise.resolve(user);
      p.select = jest.fn().mockResolvedValue(user);
      User.findById.mockReturnValueOnce(p);
    };

    it('handoverItem refuses non-ready_for_pickup item with 409', async () => {
      mockAuthUser(mockFaculty);
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({
          _id: itemId,
          title: 'Bag',
          custodyStatus: 'department_received',
          custodyDepartment: 'CSE Department',
        }),
      });

      const res = await request(app)
        .patch(`/api/items/${itemId}/handover`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(res.status).toBe(409);
    });

    it('handoverItem refuses when faculty department does not match item department with 403', async () => {
      mockAuthUser(mockFaculty);
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({
          _id: itemId,
          title: 'Bag',
          custodyStatus: 'ready_for_pickup',
          custodyDepartment: 'ECE Department',
        }),
      });

      const res = await request(app)
        .patch(`/api/items/${itemId}/handover`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(res.status).toBe(403);
    });

    it('handoverItem refuses ready_for_pickup item without resolved dispute with 409', async () => {
      mockAuthUser(mockFaculty);
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({
          _id: itemId,
          title: 'Bag',
          custodyStatus: 'ready_for_pickup',
          custodyDepartment: 'CSE Department',
        }),
      });
      Dispute.findOne.mockReturnValueOnce({
        sort: jest.fn().mockReturnValue({
          session: jest.fn().mockResolvedValue(null),
        }),
      });

      const res = await request(app)
        .patch(`/api/items/${itemId}/handover`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);

      expect(res.status).toBe(409);
    });

    it('handoverItem ignores challengerId/recipientId from body and uses dispute.challengerId', async () => {
      mockAuthUser(mockFaculty);
      const itemDoc = {
        _id: itemId,
        title: 'Watch',
        custodyStatus: 'ready_for_pickup',
        custodyDepartment: 'CSE Department',
        save: jest.fn().mockResolvedValue(true),
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });
      Dispute.findOne.mockReturnValueOnce({
        sort: jest.fn().mockReturnValue({
          session: jest.fn().mockResolvedValue({
            _id: disputeId,
            itemId,
            challengerId,
            currentOwnerId: ownerId,
            status: 'ready_for_pickup',
          }),
        }),
      });
      Claim.findOne
        .mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) })
        .mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) })
        .mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) });
      Activity.create.mockClear();
      Activity.create.mockResolvedValueOnce([{}]);
      Notification.create.mockClear();
      Notification.create.mockResolvedValueOnce([{}]);

      const res = await request(app)
        .patch(`/api/items/${itemId}/handover`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ challengerId: spoofId, recipientId: spoofId });

      expect(res.status).toBe(200);
      expect(Activity.create).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ userId: challengerId })]),
        expect.objectContaining({ session: expect.anything(), ordered: true })
      );
      expect(Notification.create).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ userId: challengerId })]),
        expect.objectContaining({ session: expect.anything(), ordered: true })
      );
    });

    it('approveClaim ready_for_pickup refuses when claimant is not dispute challenger with 409', async () => {
      mockAuthUser(mockFaculty);
      Claim.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
              session: jest.fn().mockResolvedValue({
                _id: claimId,
                department: 'CSE Department',
                status: 'pending',
                claimant: { _id: spoofId, name: 'Wrong User' },
                itemId: { _id: itemId, title: 'Phone', custodyStatus: 'ready_for_pickup' },
              }),
            }),
          }),
        }),
      });
      Dispute.findOne.mockReturnValueOnce({
        sort: jest.fn().mockReturnValue({
          session: jest.fn().mockResolvedValue({
            _id: disputeId,
            itemId,
            challengerId,
            currentOwnerId: ownerId,
            status: 'ready_for_pickup',
          }),
        }),
      });

      const res = await request(app)
        .patch(`/api/claims/${claimId}/approve`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ verificationMethod: 'ID Card', verificationNotes: 'Checked' });

      expect(res.status).toBe(409);
    });

    it('GET /api/items/ready-for-pickup enforces auth, faculty role, and department filter', async () => {
      const unauth = await request(app).get('/api/items/ready-for-pickup');
      expect(unauth.status).toBe(401);

      mockAuthUser(mockStudent);
      const studentRes = await request(app)
        .get('/api/items/ready-for-pickup')
        .set('Cookie', [studentCookie]);
      expect(studentRes.status).toBe(403);

      mockAuthUser(mockFaculty);
      Item.find.mockClear();
      Item.find.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([
              { _id: itemId, title: 'Recovered Keys', custodyStatus: 'ready_for_pickup', custodyDepartment: 'CSE Department' },
            ]),
          }),
        }),
      });
      Dispute.findOne.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            sort: jest.fn().mockReturnValue({
              lean: jest.fn().mockResolvedValue({
                _id: disputeId,
                challengerId: { _id: challengerId, name: 'Rightful Owner', email: 'ro@campus.edu' },
                status: 'ready_for_pickup',
              }),
            }),
          }),
        }),
      });

      const facultyRes = await request(app)
        .get('/api/items/ready-for-pickup')
        .set('Cookie', [facultyCookie]);
      expect(facultyRes.status).toBe(200);
      expect(Item.find).toHaveBeenCalledWith(
        expect.objectContaining({
          custodyStatus: 'ready_for_pickup',
          $or: [{ custodyDepartment: 'CSE Department' }, { custodyLocation: 'CSE Department' }],
        })
      );
      expect(facultyRes.body).toHaveLength(1);
      expect(facultyRes.body[0].challenger.name).toBe('Rightful Owner');
    });

    it('disputeRoutes refuses faculty with 403 on GET /, PATCH /:id/resolve, PATCH /:id/recover', async () => {
      mockAuthUser(mockFaculty);
      const getRes = await request(app)
        .get('/api/disputes')
        .set('Cookie', [facultyCookie]);
      expect(getRes.status).toBe(403);

      mockAuthUser(mockFaculty);
      const resolveRes = await request(app)
        .patch(`/api/disputes/${disputeId}/resolve`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ action: 'reject' });
      expect(resolveRes.status).toBe(403);

      mockAuthUser(mockFaculty);
      const recoverRes = await request(app)
        .patch(`/api/disputes/${disputeId}/recover`)
        .set('Cookie', [facultyCookie])
        .set('X-CSRF-Token', csrfToken);
      expect(recoverRes.status).toBe(403);
    });

    it('disputeRoutes allows admin on GET /, PATCH /:id/resolve, PATCH /:id/recover', async () => {
      Dispute.find.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
              sort: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([]),
              }),
            }),
          }),
        }),
      });
      const getRes = await request(app)
        .get('/api/disputes')
        .set('Cookie', [adminPanelCookie]);
      expect(getRes.status).toBe(200);

      const disputeDoc = {
        _id: disputeId,
        status: 'pending',
        itemId: { _id: itemId },
        challengerId: { _id: challengerId, name: 'Challenger', email: 'c@campus.edu' },
        currentOwnerId: { _id: ownerId, name: 'Owner', email: 'o@campus.edu' },
        save: jest.fn().mockResolvedValue(true),
      };
      const itemDoc = {
        _id: itemId,
        title: 'Backpack',
        custodyStatus: 'returned',
        isDisputed: true,
        save: jest.fn().mockResolvedValue(true),
      };
      Dispute.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
              session: jest.fn().mockResolvedValue(disputeDoc),
            }),
          }),
        }),
      });
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });
      Activity.create.mockResolvedValueOnce([{}]);

      const resolveRes = await request(app)
        .patch(`/api/disputes/${disputeId}/resolve`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ action: 'reject' });
      expect(resolveRes.status).toBe(200);

      const recoverDisputeDoc = {
        _id: disputeId,
        status: 'recall_pending',
        itemId: { _id: itemId },
        challengerId: { _id: challengerId, name: 'Challenger', email: 'c@campus.edu' },
        currentOwnerId: { _id: ownerId, name: 'Owner', email: 'o@campus.edu' },
        save: jest.fn().mockResolvedValue(true),
      };
      const recoverItemDoc = {
        _id: itemId,
        title: 'Backpack',
        custodyStatus: 'recall_pending',
        save: jest.fn().mockResolvedValue(true),
      };
      Dispute.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
              session: jest.fn().mockResolvedValue(recoverDisputeDoc),
            }),
          }),
        }),
      });
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(recoverItemDoc) });
      Notification.create.mockResolvedValueOnce([{}]);
      Activity.create.mockResolvedValueOnce([{}]);

      const recoverRes = await request(app)
        .patch(`/api/disputes/${disputeId}/recover`)
        .set('Cookie', [adminPanelCookie])
        .set('X-CSRF-Token', csrfToken);
      expect(recoverRes.status).toBe(200);
    });
  });

  describe('Test Suite 24: Admin Dispute Compare Reports', () => {
    const disputeId = '507f1f77bcf86cd799439171';
    const itemId = '507f1f77bcf86cd799439172';
    const ownerId = '507f1f77bcf86cd799439173';
    const disputerId = '507f1f77bcf86cd799439174';
    const ownerLostId = '507f1f77bcf86cd799439175';
    const disputerLostId = '507f1f77bcf86cd799439176';
    const studentId = '507f1f77bcf86cd799439177';

    const mockStudent = {
      _id: studentId,
      name: 'Student User',
      email: 'studentcmp@campus.edu',
      role: 'user',
      tokenVersion: 0,
      isVerified: true,
    };

    let adminPanelCookie;
    let studentCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      adminPanelCookie = `token=${jwt.sign({ email: 'admin@campus.edu', role: 'admin', isAdmin: true }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
      studentCookie = `token=${jwt.sign({ id: studentId, userId: studentId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
    });

    const mockDisputeCompareFind = (doc) => {
      Dispute.findById.mockReturnValueOnce({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
              lean: jest.fn().mockResolvedValue(doc),
            }),
          }),
        }),
      });
    };

    const mockClaimFindOneLean = (doc) => {
      Claim.findOne.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          populate: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(doc),
          }),
        }),
      });
    };

    it('returns 200 with both sides and omits email/phone/contact/password fields', async () => {
      mockDisputeCompareFind({
        _id: disputeId,
        status: 'pending',
        reason: 'This is my blue backpack',
        proofUrl: 'https://example.com/proof.jpg',
        createdAt: new Date('2026-12-10T10:00:00Z'),
        itemId: {
          _id: itemId,
          title: 'Blue Backpack',
          category: 'Bag / Backpack',
          custodyDepartment: 'CSE Department',
          handoverDate: new Date('2026-12-09T10:00:00Z'),
          contact_email: 'leak@campus.edu',
        },
        currentOwnerId: {
          _id: ownerId,
          name: 'Alice Owner',
          email: 'alice@campus.edu',
          password: 'hashed-password',
        },
        challengerId: {
          _id: disputerId,
          name: 'Bob Disputer',
          email: 'bob@campus.edu',
          password: 'hashed-password-2',
        },
      });

      mockClaimFindOneLean({
        claimType: 'manual_review',
        manualReasonType: 'wording_difference',
        manualReasonText: 'Has my initials inside',
        verificationMethod: 'ID Card',
        verificationNotes: 'Matched description',
        createdAt: new Date('2026-12-08T10:00:00Z'),
        lostItemId: {
          _id: ownerLostId,
          title: 'Lost Navy Bag',
          description: 'Navy bag with zipper',
          category: 'Bag / Backpack',
          location: 'Library',
          date_occurred: new Date('2026-12-07T00:00:00Z'),
          image_url: 'https://example.com/owner.jpg',
          contact_email: 'owner-contact@campus.edu',
          contact_phone: '9999999999',
        },
      });

      mockClaimFindOneLean({
        lostItemId: {
          _id: disputerLostId,
          title: 'Lost Blue Backpack',
          description: 'Blue bag with laptop sleeve',
          category: 'Bag / Backpack',
          location: 'Canteen',
          date_occurred: new Date('2026-12-06T00:00:00Z'),
          image_url: 'https://example.com/disputer.jpg',
          contact_email: 'disputer-contact@campus.edu',
          contact_phone: '8888888888',
        },
      });

      const res = await request(app)
        .get(`/api/admin/disputes/${disputeId}/compare`)
        .set('Cookie', [adminPanelCookie]);

      expect(res.status).toBe(200);
      expect(res.body.foundItem.title).toBe('Blue Backpack');
      expect(res.body.foundItem.custodyLocation).toBe('CSE Department');
      expect(res.body.currentOwner.name).toBe('Alice Owner');
      expect(res.body.currentOwner.lostReport.title).toBe('Lost Navy Bag');
      expect(res.body.currentOwner.claim.manualReasonText).toBe('Has my initials inside');
      expect(res.body.disputer.name).toBe('Bob Disputer');
      expect(res.body.disputer.lostReport.title).toBe('Lost Blue Backpack');
      expect(res.body.disputer.reason).toBe('This is my blue backpack');

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('alice@campus.edu');
      expect(serialized).not.toContain('bob@campus.edu');
      expect(serialized).not.toContain('leak@campus.edu');
      expect(serialized).not.toContain('contact_email');
      expect(serialized).not.toContain('contact_phone');
      expect(serialized).not.toContain('password');
      expect(serialized).not.toContain('"email"');
    });

    it('returns 403 for a student', async () => {
      const p = Promise.resolve(mockStudent);
      p.select = jest.fn().mockResolvedValue(mockStudent);
      User.findById.mockReturnValueOnce(p);

      const res = await request(app)
        .get(`/api/admin/disputes/${disputeId}/compare`)
        .set('Cookie', [studentCookie]);

      expect(res.status).toBe(403);
    });

    it('returns 400 for an invalid dispute id', async () => {
      const res = await request(app)
        .get('/api/admin/disputes/not-an-object-id/compare')
        .set('Cookie', [adminPanelCookie]);

      expect(res.status).toBe(400);
    });

    it('returns null when lost reports are missing', async () => {
      mockDisputeCompareFind({
        _id: disputeId,
        status: 'pending',
        reason: 'Missing reports case',
        proofUrl: null,
        createdAt: new Date('2026-12-10T10:00:00Z'),
        itemId: {
          _id: itemId,
          title: 'Silver Watch',
          category: 'Accessories',
          custodyLocation: 'Main Desk',
          handoverDate: new Date('2026-12-09T10:00:00Z'),
        },
        currentOwnerId: { _id: ownerId, name: 'Alice Owner' },
        challengerId: { _id: disputerId, name: 'Bob Disputer' },
      });

      mockClaimFindOneLean(null);
      mockClaimFindOneLean(null);
      Item.findOne.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(null),
          }),
        }),
      });

      const res = await request(app)
        .get(`/api/admin/disputes/${disputeId}/compare`)
        .set('Cookie', [adminPanelCookie]);

      expect(res.status).toBe(200);
      expect(res.body.currentOwner.lostReport).toBeNull();
      expect(res.body.currentOwner.claim).toBeNull();
      expect(res.body.disputer.lostReport).toBeNull();
    });
  });

  describe('Test Suite 25: Dispute Raised Notification', () => {
    const itemId = '507f1f77bcf86cd799439181';
    const finderId = '507f1f77bcf86cd799439182';
    const ownerId = '507f1f77bcf86cd799439183';
    const disputerId = '507f1f77bcf86cd799439184';
    const savedDisputeId = '507f1f77bcf86cd799439185';

    const mockDisputer = {
      _id: disputerId,
      name: 'Secret Disputer Name',
      email: 'secret-disputer@campus.edu',
      role: 'user',
      tokenVersion: 0,
      isVerified: true,
    };

    let disputerCookie;

    beforeAll(() => {
      const secret = process.env.JWT_SECRET;
      disputerCookie = `token=${jwt.sign({ id: disputerId, userId: disputerId, role: 'user', tokenVersion: 0 }, secret, { expiresIn: '1h' })}; csrfToken=${csrfToken}`;
    });

    const mockAuthUser = (user) => {
      const p = Promise.resolve(user);
      p.select = jest.fn().mockResolvedValue(user);
      User.findById.mockReturnValueOnce(p);
    };

    const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    it('creates one dispute_raised notification for current owner without disputer info or reason', async () => {
      mockAuthUser(mockDisputer);
      const itemDoc = {
        _id: itemId,
        title: 'Silver Laptop Sleeve',
        custodyStatus: 'returned',
        status: 'resolved',
        postedBy: finderId,
        handoverDate: daysAgo(2),
        save: jest.fn().mockResolvedValue(true),
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });
      Claim.findOne.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({ _id: 'c-owner', itemId, status: 'approved', claimant: ownerId }),
      });
      Dispute.findOne.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) });
      Dispute.mockImplementationOnce((data) => ({
        ...data,
        _id: savedDisputeId,
        save: jest.fn().mockResolvedValue({ ...data, _id: savedDisputeId }),
      }));
      Activity.create.mockClear();
      Activity.create.mockResolvedValueOnce([{}]);
      Notification.create.mockClear();
      Notification.create.mockResolvedValueOnce([{}]);

      const reason = 'Unique private reason XYZ123';
      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [disputerCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason });

      expect(res.status).toBe(201);
      expect(Notification.create).toHaveBeenCalledTimes(1);
      const [docs, opts] = Notification.create.mock.calls[0];
      expect(docs).toHaveLength(1);
      expect(docs[0].userId).toBe(ownerId);
      expect(docs[0].type).toBe('dispute_raised');
      expect(docs[0].itemId).toBe(itemId);
      expect(docs[0].itemTitle).toBe('Silver Laptop Sleeve');
      expect(docs[0].disputeId).toBe(savedDisputeId);
      expect(docs[0].message).toContain('Silver Laptop Sleeve');
      expect(docs[0].message).not.toContain(mockDisputer.name);
      expect(docs[0].message).not.toContain(mockDisputer.email);
      expect(docs[0].message).not.toContain(reason);
      expect(opts).toEqual(expect.objectContaining({ session: expect.anything(), ordered: true }));
    });

    it('does not create a notification when dispute window has expired', async () => {
      mockAuthUser(mockDisputer);
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({
          _id: itemId,
          title: 'Silver Laptop Sleeve',
          custodyStatus: 'returned',
          status: 'resolved',
          postedBy: finderId,
          handoverDate: daysAgo(10),
        }),
      });
      Notification.create.mockClear();

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [disputerCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Too late' });

      expect(res.status).toBe(400);
      expect(Notification.create).not.toHaveBeenCalled();
    });

    it('does not create a notification when a duplicate pending dispute exists', async () => {
      mockAuthUser(mockDisputer);
      Item.findById.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({
          _id: itemId,
          title: 'Silver Laptop Sleeve',
          custodyStatus: 'returned',
          status: 'resolved',
          postedBy: finderId,
          handoverDate: daysAgo(2),
        }),
      });
      Claim.findOne.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({ _id: 'c-owner', itemId, status: 'approved', claimant: ownerId }),
      });
      Dispute.findOne.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({ _id: savedDisputeId, status: 'pending' }),
      });
      Notification.create.mockClear();

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [disputerCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Duplicate attempt' });

      expect(res.status).toBe(400);
      expect(Notification.create).not.toHaveBeenCalled();
    });

    it('rolls back with 500 if notification creation fails', async () => {
      mockAuthUser(mockDisputer);
      const itemDoc = {
        _id: itemId,
        title: 'Silver Laptop Sleeve',
        custodyStatus: 'returned',
        status: 'resolved',
        postedBy: finderId,
        handoverDate: daysAgo(2),
        save: jest.fn().mockResolvedValue(true),
      };
      Item.findById.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(itemDoc) });
      Claim.findOne.mockReturnValueOnce({
        session: jest.fn().mockResolvedValue({ _id: 'c-owner', itemId, status: 'approved', claimant: ownerId }),
      });
      Dispute.findOne.mockReturnValueOnce({ session: jest.fn().mockResolvedValue(null) });
      Dispute.mockImplementationOnce((data) => ({
        ...data,
        _id: savedDisputeId,
        save: jest.fn().mockResolvedValue({ ...data, _id: savedDisputeId }),
      }));
      Activity.create.mockResolvedValueOnce([{}]);
      Notification.create.mockRejectedValueOnce(new Error('DB notification write failed'));

      const res = await request(app)
        .post('/api/disputes')
        .set('Cookie', [disputerCookie])
        .set('X-CSRF-Token', csrfToken)
        .send({ itemId, reason: 'Trigger rollback' });

      expect(res.status).toBe(500);
    });
  });
});

