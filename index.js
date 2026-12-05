import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import Stripe from 'stripe';

const app = express();
const port = process.env.PORT;

// middleware
app.use(express.json());
app.use(cors());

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
const tutionCollection = database.collection("tutions");
const applicationCollection = database.collection("applications");
const paymentCollection = database.collection("payments");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const CLIENT_URL = (process.env.CLIENT_URL).replace(/\/+$/, '');

const ALLOWED_STATUSES = new Set(["pending", "approved", "rejected"]);
const ALLOWED_APPLICATION_STATUSES = new Set(["pending", "accepted", "rejected"]);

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

// List registered users from Better Auth `user` collection
app.get('/users', async (req, res) => {
  try {
    const docs = await userCollection
      .find({}, { projection: { name: 1, email: 1, role: 1, accountType: 1, plan: 1, school: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({
      ok: true,
      data: docs.map((u) => ({
        id: u._id.toString(),
        name: u.name || 'User',
        email: u.email || '',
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

// Create a new tuition post (defaults to pending approval)
app.post('/tutions', async (req, res) => {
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
    res.json({ ok: true, data: docs.map(serializeTution) });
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
    res.json({ ok: true, data: serializeTution(doc) });
  } catch (err) {
    console.error('Error fetching tution:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch tuition.' });
  }
});

// Update tuition approval status (pending | approved | rejected)
app.patch('/tutions/:id/status', async (req, res) => {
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
app.get('/applications', async (req, res) => {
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
    res.json({ ok: true, data: docs.map(serializeTution) });
  } catch (err) {
    console.error('Error fetching applications:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch applications.' });
  }
});

// Create a new student application (defaults to pending)
app.post('/applications', async (req, res) => {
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
app.patch('/applications/:id/status', async (req, res) => {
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
app.delete('/applications/:id', async (req, res) => {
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
app.post('/payments/checkout', async (req, res) => {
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

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});