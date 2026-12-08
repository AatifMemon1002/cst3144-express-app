require('dotenv').config();

const { MongoClient } = require('mongodb');
const lessons = require('./data/lessons.json');

const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || 'afterschool';

async function seed() {
  if (!MONGODB_URI) {
    throw new Error('MONGODB_URI is not set. Copy .env.example to .env and add your Atlas connection string.');
  }

  const client = new MongoClient(MONGODB_URI);
  try {
    await client.connect();
    const db = client.db(DB_NAME);

    await db.collection('lesson').deleteMany({});
    const result = await db.collection('lesson').insertMany(lessons);
    console.log(`Inserted ${result.insertedCount} lessons into "${DB_NAME}.lesson"`);

    if (process.argv.includes('--reset-orders')) {
      await db.collection('order').deleteMany({});
      console.log(`Cleared "${DB_NAME}.order"`);
    }
  } finally {
    await client.close();
  }
}

seed().catch((err) => {
  console.error('Seeding failed:', err.message);
  process.exit(1);
});
