/**
 * CST3144 - After School Lessons - Express.js back-end
 *
 * REST API that the Vue.js front-end talks to with fetch().
 * Data is stored in MongoDB Atlas using the native MongoDB Node.js driver.
 *
 * Collections:
 *   lesson - { subject, price, spaces, image }
 *   order  - { name, phone, lessons: [{ lessonId, subject, spaces }], totalSpaces, createdAt }
 *
 * Routes:
 *   GET  /lessons          -> all lessons (JSON)
 *   GET  /search?q=term    -> lessons whose subject, price or spaces match "term"
 *   POST /orders           -> save a new order in the "order" collection
 *   PUT  /lessons/:id      -> update any attribute of a lesson (e.g. spaces)
 *   GET  /images/:file     -> lesson image, or a JSON error if the file does not exist
 */

require('dotenv').config();

// Use Google and Cloudflare DNS to look up the Atlas cluster address.
// Some home and school networks time out on the lookup MongoDB needs (querySrv ETIMEOUT).
require('dns').setServers(['8.8.8.8', '1.1.1.1']);

const express = require('express');
const path = require('path');
const fs = require('fs');
const { MongoClient, ObjectId } = require('mongodb');

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || 'afterschool';
const IMAGES_DIR = path.join(__dirname, 'images');

// Same validation rules as the front-end checkout form
const NAME_PATTERN = /^[A-Za-z ]+$/; // letters (and spaces between names) only
const PHONE_PATTERN = /^[0-9]+$/; // numbers only
const SEARCH_FIELDS = ['subject', 'price', 'spaces'];

const app = express();
let db; // set once the MongoDB connection is open

const lessonCollection = () => db.collection('lesson');
const orderCollection = () => db.collection('order');

// Lets async route handlers pass errors to the error-handling middleware
const asyncRoute = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

const isObjectId = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);

// Escapes characters such as . * + ? so a search term is matched literally
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ------------------------------------------------------------------ */
/* Middleware                                                          */
/* ------------------------------------------------------------------ */

// 1. Logger: prints every request to the server console
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    const time = new Date().toISOString();
    const duration = Date.now() - startedAt;
    console.log(`[${time}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${duration} ms)`);
    if ((req.method === 'POST' || req.method === 'PUT') && req.body && Object.keys(req.body).length) {
      console.log(`    body: ${JSON.stringify(req.body)}`);
    }
  });
  next();
});

// 2. CORS: the Vue app is served from GitHub Pages, a different origin
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204); // pre-flight request
  next();
});

// 3. Parse JSON request bodies (used by POST and PUT)
app.use(express.json());

// 4. Static file middleware: returns lesson images, or an error if the file does not exist
app.use('/images', (req, res) => {
  let fileName;
  try {
    fileName = path.basename(decodeURIComponent(req.path)); // basename blocks "../" tricks
  } catch {
    return res.status(400).json({ error: 'Invalid image path' });
  }

  const filePath = path.join(IMAGES_DIR, fileName);
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      return res.status(404).json({ error: `Image not found: ${fileName || '(none)'}` });
    }
    res.sendFile(filePath);
  });
});

/* ------------------------------------------------------------------ */
/* REST API routes                                                     */
/* ------------------------------------------------------------------ */

app.get('/', (req, res) => {
  res.json({
    message: 'After School Lessons API is running',
    endpoints: [
      'GET /lessons',
      'GET /search?q=term',
      'POST /orders',
      'PUT /lessons/:id',
      'GET /images/:fileName',
    ],
  });
});

// GET all lessons
app.get('/lessons', asyncRoute(async (req, res) => {
  const lessons = await lessonCollection().find({}).sort({ subject: 1 }).toArray();
  res.json(lessons);
}));

// GET search - full-text "search as you type" on subject, price and spaces.
// price and spaces are numbers, so they are converted to strings before matching,
// e.g. "10" matches a price of 100 and "5" matches 5 spaces.
app.get('/search', asyncRoute(async (req, res) => {
  const term = String(req.query.q || '').trim();
  let filter = {};

  if (term) {
    const pattern = escapeRegex(term);
    filter = {
      $expr: {
        $or: SEARCH_FIELDS.map((field) => ({
          $regexMatch: {
            input: { $ifNull: [{ $toString: `$${field}` }, ''] },
            regex: pattern,
            options: 'i', // case-insensitive
          },
        })),
      },
    };
  }

  const lessons = await lessonCollection().find(filter).sort({ subject: 1 }).toArray();
  res.json(lessons);
}));

// POST a new order
// Body: { "name": "Jane Doe", "phone": "0501234567", "lessons": [{ "lessonId": "...", "spaces": 2 }] }
app.post('/orders', asyncRoute(async (req, res) => {
  const { name, lessons } = req.body || {};
  const phone = req.body && req.body.phone !== undefined ? String(req.body.phone) : '';
  const details = [];

  if (typeof name !== 'string' || !NAME_PATTERN.test(name.trim())) {
    details.push('name is required and must contain letters only');
  }
  if (!PHONE_PATTERN.test(phone.trim())) {
    details.push('phone is required and must contain numbers only');
  }
  if (!Array.isArray(lessons) || lessons.length === 0) {
    details.push('lessons must be a non-empty array of { lessonId, spaces }');
  } else {
    lessons.forEach((item, i) => {
      if (!item || !isObjectId(item.lessonId)) details.push(`lessons[${i}].lessonId is not a valid id`);
      if (!item || !Number.isInteger(item.spaces) || item.spaces < 1) {
        details.push(`lessons[${i}].spaces must be a whole number of at least 1`);
      }
    });
  }
  if (details.length) return res.status(400).json({ error: 'Invalid order', details });

  // Combine repeated lesson ids, e.g. two entries for the same lesson
  const spacesById = {};
  lessons.forEach(({ lessonId, spaces }) => {
    spacesById[lessonId] = (spacesById[lessonId] || 0) + spaces;
  });

  // Check every lesson exists and still has enough spaces
  const ids = Object.keys(spacesById).map((id) => new ObjectId(id));
  const found = await lessonCollection().find({ _id: { $in: ids } }).toArray();
  const orderLessons = [];

  for (const [lessonId, spaces] of Object.entries(spacesById)) {
    const lesson = found.find((l) => l._id.toString() === lessonId);
    if (!lesson) return res.status(404).json({ error: `Lesson ${lessonId} does not exist` });
    if (lesson.spaces < spaces) {
      return res.status(409).json({
        error: `Only ${lesson.spaces} space(s) left for ${lesson.subject}`,
      });
    }
    orderLessons.push({ lessonId: lesson._id, subject: lesson.subject, spaces });
  }

  const order = {
    name: name.trim(),
    phone: phone.trim(),
    lessons: orderLessons,
    totalSpaces: orderLessons.reduce((sum, l) => sum + l.spaces, 0),
    createdAt: new Date(),
  };

  const result = await orderCollection().insertOne(order);
  res.status(201).json({ message: 'Order saved', orderId: result.insertedId });
}));

// PUT - update any attribute of a lesson, e.g. { "spaces": 3 }
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const UPDATABLE_FIELDS = {
  subject: isText,
  image: isText,
  price: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  spaces: (v) => Number.isInteger(v) && v >= 0,
};

app.put('/lessons/:id', asyncRoute(async (req, res) => {
  const { id } = req.params;
  if (!isObjectId(id)) return res.status(400).json({ error: 'Invalid lesson id' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const changes = {};
  const details = [];

  for (const [field, value] of Object.entries(body)) {
    const isValid = UPDATABLE_FIELDS[field];
    if (!isValid) details.push(`${field} cannot be updated`);
    else if (!isValid(value)) details.push(`${field} has an invalid value`);
    else changes[field] = value;
  }
  if (details.length) return res.status(400).json({ error: 'Invalid update', details });
  if (Object.keys(changes).length === 0) {
    return res.status(400).json({ error: `Nothing to update. Allowed fields: ${Object.keys(UPDATABLE_FIELDS).join(', ')}` });
  }

  const updated = await lessonCollection().findOneAndUpdate(
    { _id: new ObjectId(id) },
    { $set: changes },
    { returnDocument: 'after' },
  );
  if (!updated) return res.status(404).json({ error: `Lesson ${id} does not exist` });

  res.json({ message: 'Lesson updated', lesson: updated });
}));

/* ------------------------------------------------------------------ */
/* 404 and error handling                                              */
/* ------------------------------------------------------------------ */

app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body is not valid JSON' });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

/* ------------------------------------------------------------------ */
/* Start: connect to MongoDB first, then listen for requests           */
/* ------------------------------------------------------------------ */

async function start() {
  if (!MONGODB_URI) {
    console.error('MONGODB_URI is not set. Copy .env.example to .env and add your Atlas connection string.');
    process.exit(1);
  }
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(DB_NAME);
  console.log(`Connected to MongoDB database "${DB_NAME}"`);

  app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
}

if (require.main === module) {
  start().catch((err) => {
    console.error('Failed to start the server:', err.message);
    process.exit(1);
  });
}

// Exported for testing
module.exports = { app, setDb: (database) => { db = database; } };