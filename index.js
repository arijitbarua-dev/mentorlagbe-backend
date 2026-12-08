import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import Stripe from 'stripe';

const app = express();
const port = process.env.PORT;

// middleware
app.use(express.json({ limit: '10mb' }));
app.use(cors());

const myLogger = (req, res, next) => {
  console.log("Now hitting api", req.url, req.headers)
  next();
}

// MongoDB
const client = new MongoClient(process.env.MONGODB_URL);


export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const connectedClient = await connectToMongoDB();
const database = connectedClient.db("MentorLagbe");
const userCollection = database.collection("user");
const sessionCollection = database.collection("session");
const tutionCollection = database.collection("tutions");
const applicationCollection = database.collection("applications");
const paymentCollection = database.collection("payments");
const bookmarkCollection = database.collection("bookmarks");
const uploadCollection = database.collection("uploads");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const CLIENT_URL = (process.env.CLIENT_URL).replace(/\/+$/, '');

const ALLOWED_STATUSES = new Set(["pending", "approved", "rejected"]);
const ALLOWED_APPLICATION_STATUSES = new Set(["pending", "accepted", "rejected"]);

// Plan limits: free accounts are capped, "pro" accounts are unlimited.
const PRO_STUDENT_AMOUNT = 1000; // $10.00 USD in cents
const PRO_TUTOR_AMOUNT = 1500;   // $15.00 USD in cents
const FREE_TUTOR_TUITION_LIMIT = 2;
const FREE_STUDENT_BOOKMARK_LIMIT = 5;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive lookup of a Better Auth `user` document by email. */
async function findUserByEmail(email) {
  const trimmed = String(email ?? '').trim();
  if (!trimmed) return null;
  return userCollection.findOne({
    email: { $regex: `^${escapeRegex(trimmed)}$`, $options: 'i' },
  });
}

/** Lookup a Better Auth `user` document by userId (ObjectId/string) or email. */
async function findUserByIdentity(userId, email) {
  if (userId) {
    const strId = String(userId);
    if (ObjectId.isValid(strId)) {
      const byObjId = await userCollection.findOne({ _id: new ObjectId(strId) });
      if (byObjId) return byObjId;
    }
    const byId = await userCollection.findOne({ id: strId });
    if (byId) return byId;
  }
  if (email) return findUserByEmail(email);
  return null;
}

function getEffectiveRole(user) {
  if (!user) return 'student';
  if (user.accountType === 'admin') return 'admin';
  return String(user.role || user.accountType || 'student').toLowerCase();
}

async function getAvatarMap(emails) {
  const unique = [...new Set(emails.map((e) => String(e ?? '').trim().toLowerCase()).filter(Boolean))];
  if (unique.length === 0) return new Map();
  const users = await userCollection
    .find(
      { email: { $in: unique.map((e) => new RegExp(`^${escapeRegex(e)}$`, 'i')) } },
      { projection: { email: 1, image: 1 } }
    )
    .toArray();
  const map = new Map();
  for (const u of users) {
    if (u.email && u.image) map.set(u.email.toLowerCase(), String(u.image));
  }
  return map;
}

function serializeTution(doc) {
  if (!doc) return null;
  return {
    ...doc,
    id: doc._id.toString(),
    _id: doc._id.toString(),
  };
}

app.get('/', (req, res) => {
  res.send('Hello World!');
});

// Store uploaded image in MongoDB as fallback when ImgBB is unavailable
app.post('/uploads', async (req, res) => {
  try {
    const body = req.body ?? {};
    const mimeType = String(body.mimeType ?? '').trim();
    const base64 = String(body.base64 ?? '').trim();

    if (!/^image\/(png|jpe?g|webp)$/.test(mimeType) || !base64) {
      return res.status(400).json({ ok: false, message: 'Invalid image payload.' });
    }

    const result = await uploadCollection.insertOne({
      mimeType,
      base64,
      createdAt: new Date().toISOString(),
    });

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    res.status(201).json({
      ok: true,
      url: `${baseUrl}/uploads/${result.insertedId.toString()}`,
    });
  } catch (err) {
    console.error('Error storing upload:', err);
    res.status(500).json({ ok: false, message: 'Failed to store image.' });
  }
});

app.get('/uploads/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(404).send('Not found');
    }
    const doc = await uploadCollection.findOne({ _id: new ObjectId(id) });
    if (!doc) {
      return res.status(404).send('Not found');
    }
    res.setHeader('Content-Type', doc.mimeType || 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(Buffer.from(doc.base64, 'base64'));
  } catch (err) {
    console.error('Error serving upload:', err);
    res.status(500).send('Failed to load image');
  }
});

// Auth middleware: resolves the bearer token to the user in `req.user`.
const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader ? authHeader.split(' ')[1] : null;
    if (!token) {
      return res.status(401).send({ status: 401, message: "Unauthorized" });
    }

    const session = await sessionCollection.findOne({ token });
    if (!session) {
      return res.status(401).send({ status: 401, message: "Unauthorized" });
    }

    // Expired sessions are not valid credentials.
    if (session.expiresAt && new Date(session.expiresAt).getTime() < Date.now()) {
      return res.status(401).send({ status: 401, message: "Session expired" });
    }

    const user = await findUserByIdentity(session.userId, null);
    if (!user) {
      return res.status(401).send({ status: 401, message: "Unauthorized" });
    }

    req.user = user;
    next();
  } catch (err) {
    console.error(err);
    res.status(500).send({ status: 500, message: "Authentication failed" });
  }
}

const verifyStudent = (req, res, next) => {
  if (getEffectiveRole(req.user) !== 'student') {
    return res.status(403).send({ status: 403, message: 'Forbidden: Students only' });
  }
  next();
};

const verifyTutor = (req, res, next) => {
  if (getEffectiveRole(req.user) !== 'tutor') {
    return res.status(403).send({ status: 403, message: 'Forbidden: Tutors only' });
  }
  next();
};

const verifyAdmin = (req, res, next) => {
  if (getEffectiveRole(req.user) !== 'admin') {
    return res.status(403).send({ status: 403, message: 'Forbidden: Admins only' });
  }
  next();
};

// List registered users from Better Auth `user` collection
app.get('/users', myLogger, verifyToken, verifyAdmin, async (req, res) => {
  try {
    const docs = await userCollection
      .find({}, { projection: { name: 1, email: 1, image: 1, role: 1, accountType: 1, plan: 1, school: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({
      ok: true,
      data: docs.map((u) => ({
        id: u._id.toString(),
        name: u.name || 'User',
        email: u.email || '',
        image: u.image ? String(u.image) : '',
        role: u.accountType === 'admin' ? 'admin' : (u.role || 'student'),
        plan: u.plan === 'pro' ? 'Pro' : 'Free',
        school: u.school || '',
        createdAt: u.createdAt ? new Date(u.createdAt).toISOString() : new Date().toISOString(),
      })),
    });
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch users.' });
  }
});

// Profile of the signed-in user (used by the /profile page)
app.get('/users/profile', myLogger, verifyToken, async (req, res) => {
  try {
    const u = req.user;
    res.json({
      ok: true,
      data: {
        id: u._id.toString(),
        name: u.name || '',
        email: u.email || '',
        phone: String(u.phone ?? ''),
        image: String(u.image ?? ''),
        role: getEffectiveRole(u),
        plan: u.plan === 'pro' ? 'Pro' : 'Free',
        school: u.school || '',
        academicLevel: u.academicLevel || '',
        createdAt: u.createdAt ? new Date(u.createdAt).toISOString() : '',
      },
    });
  } catch (err) {
    console.error('Error fetching profile:', err);
    res.status(500).json({ ok: false, message: 'Failed to load your profile.' });
  }
});

// Update the signed-in user's own profile (name / phone / avatar image)
app.patch('/users/profile', myLogger, verifyToken, async (req, res) => {
  try {
    const body = req.body ?? {};
    const updates = {};

    if (body.name !== undefined) {
      const name = String(body.name ?? '').trim();
      if (name.length < 2 || name.length > 80) {
        return res.status(400).json({ ok: false, message: 'Name must be between 2 and 80 characters.' });
      }
      updates.name = name;
    }

    if (body.phone !== undefined) {
      const phone = String(body.phone ?? '').trim();
      // Optional, but when present it must look like a phone number.
      if (phone && !/^\+?[\d\s\-().]{5,20}$/.test(phone)) {
        return res.status(400).json({ ok: false, message: 'Please enter a valid phone number.' });
      }
      updates.phone = phone;
    }

    if (body.image !== undefined) {
      const image = String(body.image ?? '').trim();
      if (image && !/^https?:\/\/\S+$/i.test(image)) {
        return res.status(400).json({ ok: false, message: 'Avatar must be a valid image URL.' });
      }
      updates.image = image;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ ok: false, message: 'Nothing to update.' });
    }

    // `updatedAt` must stay a Date so Better Auth can keep parsing the user doc.
    updates.updatedAt = new Date();

    await userCollection.updateOne({ _id: req.user._id }, { $set: updates });

    const updated = { ...req.user, ...updates };
    res.json({
      ok: true,
      data: {
        id: updated._id.toString(),
        name: updated.name || '',
        email: updated.email || '',
        phone: String(updated.phone ?? ''),
        image: String(updated.image ?? ''),
        role: getEffectiveRole(updated),
        plan: updated.plan === 'pro' ? 'Pro' : 'Free',
        school: updated.school || '',
        academicLevel: updated.academicLevel || '',
      },
    });
  } catch (err) {
    console.error('Error updating profile:', err);
    res.status(500).json({ ok: false, message: 'Failed to update your profile.' });
  }
});

// Create a new tuition post (defaults to pending approval)
app.post('/tutions', myLogger, verifyToken, verifyTutor, async (req, res) => {
  try {
    const body = req.body ?? {};
    const doc = {
      title: String(body.title ?? '').trim(),
      subject: String(body.subject ?? '').trim(),
      classLevel: String(body.classLevel ?? '').trim(),
      mode: body.mode === 'online' || body.mode === 'Online'
        ? 'Online'
        : body.mode === 'hybrid' || body.mode === 'Hybrid'
          ? 'Hybrid'
          : 'Offline',
      location: String(body.location ?? '').trim(),
      timing: String(body.timing ?? '').trim(),
      monthlyFee: Number(body.monthlyFee ?? 0),
      feeType: body.feeType === 'negotiable' ? 'negotiable' : 'fixed',
      daysPerWeek: Number(body.daysPerWeek ?? 0),
      bannerImage: String(body.bannerImage ?? '').trim(),
      description: String(body.description ?? '').trim(),
      tutorName: String(body.tutorName ?? 'Verified Tutor').trim(),
      tutorEmail: String(body.tutorEmail ?? '').trim(),
      approvalStatus: 'pending',
      isActive: true,
      createdAt: new Date().toISOString(),
    };

    // Free tutors can post up to 2 tuitions; Pro tutors are unlimited.
    if (doc.tutorEmail) {
      const tutor = await findUserByEmail(doc.tutorEmail);
      if (tutor?.plan !== 'pro') {
        const posted = await tutionCollection.countDocuments({
          tutorEmail: { $regex: `^${escapeRegex(doc.tutorEmail)}$`, $options: 'i' },
        });
        if (posted >= FREE_TUTOR_TUITION_LIMIT) {
          return res.status(403).json({
            ok: false,
            message: `Free tutors can post up to ${FREE_TUTOR_TUITION_LIMIT} tuitions. Upgrade to Pro for unlimited tuition posts.`,
          });
        }
      }
    }

    const result = await tutionCollection.insertOne(doc);
    res.status(201).json({
      ok: true,
      id: result.insertedId.toString(),
      data: { ...doc, id: result.insertedId.toString(), _id: result.insertedId.toString() },
    });
  } catch (err) {
    console.error('Error creating tution:', err);
    res.status(500).json({ ok: false, message: 'Failed to create tuition post.' });
  }
});

// List tuitions (optionally filtered by approvalStatus)
app.get('/tutions', async (req, res) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const filter = ALLOWED_STATUSES.has(status) ? { approvalStatus: status } : {};
    const docs = await tutionCollection.find(filter).sort({ createdAt: -1 }).toArray();
    const avatars = await getAvatarMap(docs.map((d) => d.tutorEmail));
    res.json({
      ok: true,
      data: docs.map((d) => ({
        ...serializeTution(d),
        tutorImage: avatars.get(String(d.tutorEmail ?? '').toLowerCase()) || '',
      })),
    });
  } catch (err) {
    console.error('Error fetching tutions:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch tuitions.' });
  }
});

// Get single tuition by id
app.get('/tutions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }
    const doc = await tutionCollection.findOne({ _id: new ObjectId(id) });
    if (!doc) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }
    const avatars = await getAvatarMap([doc.tutorEmail]);
    res.json({
      ok: true,
      data: {
        ...serializeTution(doc),
        tutorImage: avatars.get(String(doc.tutorEmail ?? '').toLowerCase()) || '',
      },
    });
  } catch (err) {
    console.error('Error fetching tution:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch tuition.' });
  }
});

// Update tuition approval status (pending | approved | rejected)
app.patch('/tutions/:id/status', myLogger, verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { approvalStatus } = req.body ?? {};
    if (!ObjectId.isValid(id)) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }
    if (!ALLOWED_STATUSES.has(approvalStatus)) {
      return res.status(400).json({ ok: false, message: 'Invalid approvalStatus.' });
    }

    const result = await tutionCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { approvalStatus, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );

    if (!result) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }
    res.json({ ok: true, data: serializeTution(result) });
  } catch (err) {
    console.error('Error updating tution status:', err);
    res.status(500).json({ ok: false, message: 'Failed to update tuition status.' });
  }
});

// List applications (optionally filtered by tutor or student email)
app.get('/applications', myLogger, verifyToken, async (req, res) => {
  try {
    const tutorEmail = typeof req.query.tutorEmail === 'string' ? req.query.tutorEmail.trim().toLowerCase() : '';
    const studentEmail = typeof req.query.studentEmail === 'string' ? req.query.studentEmail.trim().toLowerCase() : '';
    const status = typeof req.query.status === 'string' ? req.query.status : '';

    const filter = {};
    if (tutorEmail) filter.tutorEmail = tutorEmail;
    if (studentEmail) filter.studentEmail = studentEmail;
    if (ALLOWED_APPLICATION_STATUSES.has(status)) filter.status = status;

    const docs = await applicationCollection
      .find(filter)
      .sort({ appliedAt: -1 })
      .toArray();
    const avatars = await getAvatarMap(
      docs.flatMap((d) => [d.studentEmail, d.tutorEmail])
    );
    res.json({
      ok: true,
      data: docs.map((d) => ({
        ...serializeTution(d),
        studentImage: avatars.get(String(d.studentEmail ?? '').toLowerCase()) || '',
        tutorImage: avatars.get(String(d.tutorEmail ?? '').toLowerCase()) || '',
      })),
    });
  } catch (err) {
    console.error('Error fetching applications:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch applications.' });
  }
});

// Create a new student application (defaults to pending)
app.post('/applications', myLogger, verifyToken, verifyStudent, async (req, res) => {
  try {
    const body = req.body ?? {};
    const tuitionId = String(body.tuitionId ?? '').trim();
    const studentEmail = String(body.studentEmail ?? '').trim().toLowerCase();

    if (!tuitionId || !studentEmail) {
      return res.status(400).json({ ok: false, message: 'tuitionId and studentEmail are required.' });
    }

    const existing = await applicationCollection.findOne({ tuitionId, studentEmail });
    if (existing) {
      return res.status(409).json({ ok: false, message: 'You have already applied to this tuition.' });
    }

    const doc = {
      tuitionId,
      tuitionTitle: String(body.tuitionTitle ?? '').trim(),
      subject: String(body.subject ?? '').trim(),
      classLevel: String(body.classLevel ?? '').trim(),
      monthlyFee: Number(body.monthlyFee ?? 0),
      tutorName: String(body.tutorName ?? 'Verified Tutor').trim(),
      tutorEmail: String(body.tutorEmail ?? '').trim().toLowerCase(),
      studentName: String(body.studentName ?? 'Student').trim(),
      studentEmail,
      studentPhone: String(body.studentPhone ?? '').trim(),
      studentCollege: String(body.studentCollege ?? '').trim(),
      preferredSchedule: String(body.preferredSchedule ?? 'Flexible').trim(),
      studentNote: String(body.studentNote ?? '').trim(),
      status: 'pending',
      appliedAt: new Date().toISOString(),
    };

    const result = await applicationCollection.insertOne(doc);
    res.status(201).json({
      ok: true,
      id: result.insertedId.toString(),
      data: serializeTution({ ...doc, _id: result.insertedId }),
    });
  } catch (err) {
    console.error('Error creating application:', err);
    res.status(500).json({ ok: false, message: 'Failed to submit application.' });
  }
});

// Update application status (pending | accepted | rejected)
app.patch('/applications/:id/status', myLogger, verifyToken, verifyTutor, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body ?? {};
    if (!ObjectId.isValid(id)) {
      return res.status(404).json({ ok: false, message: 'Application not found.' });
    }
    if (!ALLOWED_APPLICATION_STATUSES.has(status)) {
      return res.status(400).json({ ok: false, message: 'Invalid application status.' });
    }

    const result = await applicationCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );

    if (!result) {
      return res.status(404).json({ ok: false, message: 'Application not found.' });
    }
    res.json({ ok: true, data: serializeTution(result) });
  } catch (err) {
    console.error('Error updating application status:', err);
    res.status(500).json({ ok: false, message: 'Failed to update application status.' });
  }
});

// Delete/cancel a pending application
app.delete('/applications/:id', myLogger, verifyToken, verifyStudent, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(404).json({ ok: false, message: 'Application not found.' });
    }
    const result = await applicationCollection.deleteOne({
      _id: new ObjectId(id),
      status: 'pending',
    });
    if (result.deletedCount === 0) {
      return res.status(404).json({ ok: false, message: 'Pending application not found.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Error deleting application:', err);
    res.status(500).json({ ok: false, message: 'Failed to cancel application.' });
  }
});

// Create a Stripe Checkout Session for a tuition application
app.post('/payments/checkout', myLogger, verifyToken, verifyStudent, async (req, res) => {
  try {
    const body = req.body ?? {};
    const tuitionId = String(body.tuitionId ?? '').trim();
    const studentEmail = String(body.studentEmail ?? '').trim().toLowerCase();
    const studentName = String(body.studentName ?? '').trim();

    if (!tuitionId || !studentEmail) {
      return res.status(400).json({ ok: false, message: 'tuitionId and studentEmail are required.' });
    }
    if (!ObjectId.isValid(tuitionId)) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }

    const tuition = await tutionCollection.findOne({ _id: new ObjectId(tuitionId) });
    if (!tuition) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }
    if (tuition.approvalStatus !== 'approved') {
      return res.status(400).json({ ok: false, message: 'This tuition is not open for applications yet.' });
    }

    const existing = await applicationCollection.findOne({ tuitionId, studentEmail });
    if (existing) {
      return res.status(409).json({ ok: false, message: 'You have already applied to this tuition.' });
    }

    const amount = Math.round(Number(tuition.monthlyFee ?? 0) * 100);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ ok: false, message: 'This tuition has no payable fee set.' });
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency: 'bdt',
            unit_amount: amount,
            product_data: {
              name: tuition.title || 'Tuition application',
              description: `${tuition.subject} • ${tuition.classLevel} — monthly fee`,
            },
          },
          quantity: 1,
        },
      ],
      success_url: `${CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/payment/cancel`,
      customer_email: studentEmail,
      metadata: {
        type: 'tuition',
        tuitionId,
        tuitionTitle: String(tuition.title ?? ''),
        studentEmail,
        studentName,
      },
    });

    await paymentCollection.updateOne(
      { sessionId: session.id },
      {
        $set: {
          sessionId: session.id,
          type: 'tuition',
          tuitionId,
          tuitionTitle: String(tuition.title ?? ''),
          studentEmail,
          studentName,
          amount,
          currency: 'bdt',
          status: 'pending',
          updatedAt: new Date().toISOString(),
        },
        $setOnInsert: { createdAt: new Date().toISOString() },
      },
      { upsert: true }
    );

    res.status(201).json({ ok: true, id: session.id, url: session.url });
  } catch (err) {
    console.error('Error creating checkout session:', err);
    res.status(500).json({ ok: false, message: 'Could not start checkout.' });
  }
});

// Create a Stripe Checkout Session for the Pro plan (students & tutors only)
app.post('/payments/plan/checkout', myLogger, verifyToken, async (req, res) => {
  try {
    const body = req.body ?? {};
    const userEmail = String(body.userEmail ?? '').trim().toLowerCase();
    const userName = String(body.userName ?? '').trim();
    const userRole = String(body.userRole ?? '').trim().toLowerCase();

    if (!userEmail) {
      return res.status(400).json({ ok: false, message: 'userEmail is required.' });
    }
    if (userRole !== 'student' && userRole !== 'tutor') {
      return res.status(403).json({ ok: false, message: 'Only students and tutors can buy the Pro plan.' });
    }

    const user = await findUserByEmail(userEmail);
    if (user?.plan === 'pro') {
      return res.status(409).json({ ok: false, message: 'You already have a Pro plan.' });
    }

    const unitAmount = userRole === 'tutor' ? PRO_TUTOR_AMOUNT : PRO_STUDENT_AMOUNT;
    const planLabel = userRole === 'tutor' ? 'Pro Tutor Plan' : 'Pro Student Plan';

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency: 'usd',
            unit_amount: unitAmount,
            product_data: {
              name: `MentorLagbe ${planLabel}`,
              description: userRole === 'tutor'
                ? 'Unlimited tuition posts & featured placement — monthly ($15)'
                : 'Unlimited applications, bookmarks & priority badge — monthly ($10)',
            },
          },
          quantity: 1,
        },
      ],
      success_url: `${CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/payment/cancel?kind=plan`,
      customer_email: userEmail,
      metadata: {
        type: 'plan',
        planName: planLabel,
        userEmail,
        userName,
        userRole,
      },
    });

    await paymentCollection.updateOne(
      { sessionId: session.id },
      {
        $set: {
          sessionId: session.id,
          type: 'plan',
          planName: planLabel,
          userEmail,
          userName,
          userRole,
          amount: unitAmount,
          currency: 'usd',
          status: 'pending',
          updatedAt: new Date().toISOString(),
        },
        $setOnInsert: { createdAt: new Date().toISOString() },
      },
      { upsert: true }
    );

    res.status(201).json({ ok: true, id: session.id, url: session.url });
  } catch (err) {
    console.error('Error creating plan checkout session:', err);
    res.status(500).json({ ok: false, message: 'Could not start checkout.' });
  }
});

// Verify a completed Checkout Session, record the payment and submit the application
app.get('/payments/session/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !id.startsWith('cs_')) {
      return res.status(400).json({ ok: false, message: 'Invalid payment session.' });
    }

    const session = await stripe.checkout.sessions.retrieve(id, {
      expand: ['payment_intent'],
    });

    if (session.payment_status !== 'paid') {
      return res.json({ ok: true, data: { status: 'unpaid' } });
    }

    const meta = session.metadata ?? {};
    const kind = meta.type === 'plan' ? 'plan' : 'tuition';
    const tuitionId = String(meta.tuitionId ?? '');
    const studentEmail = String(meta.studentEmail ?? session.customer_details?.email ?? '').trim().toLowerCase();
    const studentName = String(meta.studentName ?? session.customer_details?.name ?? '').trim();
    const planName = String(meta.planName ?? 'Pro Monthly');
    const planEmail = String(meta.userEmail ?? session.customer_details?.email ?? '').trim().toLowerCase();
    const planUserName = String(meta.userName ?? session.customer_details?.name ?? '').trim();

    let tuitionDoc = null;
    if (tuitionId && ObjectId.isValid(tuitionId)) {
      tuitionDoc = await tutionCollection.findOne({ _id: new ObjectId(tuitionId) });
    }

    // Card details for the receipt (best effort)
    let cardBrand = '';
    let cardLast4 = '';
    try {
      const paymentIntent = session.payment_intent;
      if (paymentIntent && typeof paymentIntent === 'object') {
        const latestCharge = paymentIntent.latest_charge;
        const charge =
          typeof latestCharge === 'object'
            ? latestCharge
            : latestCharge
              ? await stripe.charges.retrieve(latestCharge)
              : null;
        const card = charge?.payment_method_details?.card;
        cardBrand = String(card?.brand ?? '');
        cardLast4 = String(card?.last4 ?? '');
      }
    } catch {
      // Card details are optional — ignore failures.
    }

    const paidAt = new Date().toISOString();
    const transactionId =
      (typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id) || session.id;

    await paymentCollection.updateOne(
      { sessionId: session.id },
      {
        $set: {
          sessionId: session.id,
          paymentIntentId: transactionId,
          ...(kind === 'plan'
            ? {
                type: 'plan',
                planName,
                userEmail: planEmail,
                userName: planUserName,
                userRole: String(meta.userRole ?? ''),
              }
            : {
                type: 'tuition',
                tuitionId,
                tuitionTitle: String(meta.tuitionTitle ?? tuitionDoc?.title ?? ''),
                studentEmail,
                studentName,
              }),
          amount: Number(session.amount_total ?? 0),
          currency: String(session.currency ?? 'bdt'),
          status: 'succeeded',
          cardBrand,
          cardLast4,
          paidAt,
          updatedAt: paidAt,
        },
        $setOnInsert: { createdAt: paidAt },
      },
      { upsert: true }
    );

    if (kind === 'plan') {
      // Payment successful: upgrade the buyer from "free" to "pro".
      if (planEmail) {
        await userCollection.updateOne(
          { email: { $regex: `^${escapeRegex(planEmail)}$`, $options: 'i' } },
          { $set: { plan: 'pro' } }
        );
      }
    } else if (tuitionDoc && studentEmail) {
      // Payment replaces manual approval: submit the application as accepted
      const existing = await applicationCollection.findOne({ tuitionId, studentEmail });
      if (!existing) {
        await applicationCollection.insertOne({
          tuitionId,
          tuitionTitle: String(tuitionDoc.title ?? ''),
          subject: String(tuitionDoc.subject ?? ''),
          classLevel: String(tuitionDoc.classLevel ?? ''),
          monthlyFee: Number(tuitionDoc.monthlyFee ?? 0),
          tutorName: String(tuitionDoc.tutorName ?? 'Verified Tutor'),
          tutorEmail: String(tuitionDoc.tutorEmail ?? '').toLowerCase(),
          studentName: studentName || 'Student',
          studentEmail,
          studentPhone: String(meta.studentPhone ?? ''),
          studentCollege: '',
          preferredSchedule: String(tuitionDoc.timing ?? 'Flexible'),
          studentNote: '',
          status: 'accepted',
          paymentSessionId: session.id,
          appliedAt: paidAt,
        });
      }
    }

    res.json({
      ok: true,
      data: kind === 'plan'
        ? {
            status: 'paid',
            kind: 'plan',
            planName,
            amount: Number(session.amount_total ?? 0),
            currency: String(session.currency ?? 'bdt'),
            transactionId,
            paidAt,
            cardBrand,
            cardLast4,
            userName: planUserName,
          }
        : {
            status: 'paid',
            kind: 'tuition',
            tuitionTitle: String(meta.tuitionTitle ?? tuitionDoc?.title ?? ''),
            amount: Number(session.amount_total ?? 0),
            currency: String(session.currency ?? 'bdt'),
            transactionId,
            paidAt,
            cardBrand,
            cardLast4,
            studentName,
          },
    });
  } catch (err) {
    console.error('Error verifying payment session:', err);
    res.status(500).json({ ok: false, message: 'We could not verify this payment.' });
  }
});


// List all Stripe payments for the admin dashboard (joined with user name/role)
app.get('/payments', myLogger, verifyToken, verifyAdmin, async (req, res) => {
  try {
    const docs = await paymentCollection.find({}).sort({ createdAt: -1 }).toArray();

    const users = await userCollection
      .find({}, { projection: { name: 1, email: 1, role: 1, accountType: 1 } })
      .toArray();
    const userByEmail = new Map(
      users.map((u) => [String(u.email ?? '').toLowerCase(), u])
    );

    const data = docs.map((doc) => {
      const type = doc.type === 'plan' ? 'plan' : 'tuition';
      const email = String(doc.userEmail || doc.studentEmail || '').toLowerCase();
      const user = userByEmail.get(email);
      const rawRole = doc.userRole || user?.role || 'student';
      const role =
        user?.accountType === 'admin' || rawRole === 'admin'
          ? 'admin'
          : rawRole === 'tutor'
            ? 'tutor'
            : 'student';
      const status =
        doc.status === 'succeeded' || doc.status === 'refunded' || doc.status === 'failed'
          ? doc.status
          : 'pending';

      return {
        id: doc._id.toString(),
        type,
        planName: type === 'plan' ? String(doc.planName || 'Pro Monthly') : 'Tuition Fee',
        amount: Number(doc.amount ?? 0),
        currency: String(doc.currency || 'bdt'),
        status,
        transactionId: String(doc.paymentIntentId || doc.sessionId || ''),
        email: user?.email || email,
        userName: user?.name || String(doc.userName || doc.studentName || 'User'),
        role,
        date: String(doc.paidAt || doc.updatedAt || doc.createdAt || new Date().toISOString()),
      };
    });

    res.json({ ok: true, data });
  } catch (err) {
    console.error('Error fetching payments:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch payments.' });
  }
});

// List a student's bookmarked tuition ids
app.get('/bookmarks', myLogger, verifyToken, verifyStudent, async (req, res) => {
  try {
    const studentEmail = String(req.query.studentEmail ?? '').trim().toLowerCase();
    if (!studentEmail) {
      return res.status(400).json({ ok: false, message: 'studentEmail is required.' });
    }

    const docs = await bookmarkCollection
      .find({ studentEmail })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({
      ok: true,
      data: docs.map((doc) => ({
        id: doc._id.toString(),
        tuitionId: String(doc.tuitionId ?? ''),
      })),
    });
  } catch (err) {
    console.error('Error fetching bookmarks:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch bookmarks.' });
  }
});

// Bookmark a tuition (free students: up to 5; Pro students: unlimited)
app.post('/bookmarks', myLogger, verifyToken, verifyStudent, async (req, res) => {
  try {
    const body = req.body ?? {};
    const studentEmail = String(body.studentEmail ?? '').trim().toLowerCase();
    const tuitionId = String(body.tuitionId ?? '').trim();

    if (!studentEmail || !tuitionId) {
      return res.status(400).json({ ok: false, message: 'studentEmail and tuitionId are required.' });
    }
    if (!ObjectId.isValid(tuitionId)) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }
    const tuition = await tutionCollection.findOne({ _id: new ObjectId(tuitionId) });
    if (!tuition) {
      return res.status(404).json({ ok: false, message: 'Tuition not found.' });
    }

    const existing = await bookmarkCollection.findOne({ studentEmail, tuitionId });
    if (existing) {
      return res.json({ ok: true, id: existing._id.toString(), already: true });
    }

    const student = await findUserByEmail(studentEmail);
    if (student?.plan !== 'pro') {
      const count = await bookmarkCollection.countDocuments({ studentEmail });
      if (count >= FREE_STUDENT_BOOKMARK_LIMIT) {
        return res.status(403).json({
          ok: false,
          message: `Free students can bookmark up to ${FREE_STUDENT_BOOKMARK_LIMIT} tuitions. Upgrade to Pro for unlimited bookmarks.`,
        });
      }
    }

    const result = await bookmarkCollection.insertOne({
      studentEmail,
      tuitionId,
      tuitionTitle: String(tuition.title ?? ''),
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ ok: true, id: result.insertedId.toString() });
  } catch (err) {
    console.error('Error adding bookmark:', err);
    res.status(500).json({ ok: false, message: 'Failed to save bookmark.' });
  }
});

// Remove a bookmark
app.delete('/bookmarks/:tuitionId', myLogger, verifyToken, verifyStudent, async (req, res) => {
  try {
    const { tuitionId } = req.params;
    const studentEmail = String(req.query.studentEmail ?? '').trim().toLowerCase();
    if (!studentEmail || !tuitionId) {
      return res.status(400).json({ ok: false, message: 'studentEmail and tuitionId are required.' });
    }

    const result = await bookmarkCollection.deleteOne({ studentEmail, tuitionId });
    res.json({ ok: true, deleted: result.deletedCount > 0 });
  } catch (err) {
    console.error('Error removing bookmark:', err);
    res.status(500).json({ ok: false, message: 'Failed to remove bookmark.' });
  }
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});