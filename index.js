import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';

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

const ALLOWED_STATUSES = new Set(["pending", "approved", "rejected"]);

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

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});