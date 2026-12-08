/**
 * check-connection.js - finds out why the server can't connect to MongoDB Atlas.
 * Put this file in the express-app folder and run:   node check-connection.js
 * Your password is never printed.
 */
const fs = require('fs');
const path = require('path');

const ok = (msg) => console.log(`   OK   ${msg}`);
const bad = (msg) => console.log(`   XX   ${msg}`);
let problems = 0;
const fail = (msg) => { bad(msg); problems++; };

// 1. Is there a .env file?
console.log('\n1. Looking for the .env file');
const envPath = path.join(__dirname, '.env');
if (!fs.existsSync(envPath)) {
  bad(`There is no file called ".env" in ${__dirname}`);
  const lookalikes = fs.readdirSync(__dirname).filter((f) => /env/i.test(f) && f !== '.env.example');
  if (lookalikes.length) console.log(`        Found instead: ${lookalikes.join(', ')}  -> rename it to exactly .env`);
  console.log('        Copy .env.example, rename the copy to .env, and put your connection string in it.');
  process.exit(1);
}
ok('.env found');

// 2. Is the connection string written correctly?
console.log('\n2. Checking MONGODB_URI');
require('dotenv').config({ path: envPath });
const uri = (process.env.MONGODB_URI || '').trim();
if (!uri) {
  bad('.env has no line starting with MONGODB_URI=  (or the file is not saved: press Ctrl + S)');
  process.exit(1);
}

if (!/^mongodb(\+srv)?:\/\//.test(uri)) fail('It must start with mongodb+srv://');
if (/[<>]/.test(uri)) fail('It still has < or > brackets in it. Remove them, e.g. <db_password> -> yourpassword');
if (/\s/.test(uri)) fail('It contains a space. Remove all spaces.');
if (/["']/.test(uri)) fail('It contains quote marks. Remove them.');
if (/USERNAME|PASTED_PASSWORD|db_password|xxxxx/i.test(uri)) fail('It still has example text (USERNAME, PASTED_PASSWORD, db_password or xxxxx). Put your real details in.');

const match = uri.match(/^mongodb(?:\+srv)?:\/\/([^:@/]*):(.*)@([^@/?]+)/);
if (!match) {
  fail('Could not find the  username:password@cluster  part. It should look like mongodb+srv://name:pass@cluster0.abcde.mongodb.net/');
} else {
  const [, user, pass, host] = match;
  console.log(`        username : ${user}`);
  console.log(`        password : ${pass.length} characters (hidden)`);
  console.log(`        cluster  : ${host}`);

  if (!user) fail('The username is empty.');
  if (/%40|@/.test(user)) fail('The username looks like an email address. Use the name from Atlas -> Security -> Database Access.');
  if (!pass) fail('The password is empty.');
  if (pass.includes('@')) fail('The password has an @ in it. Write it as %40, or give the user a letters-and-numbers password.');
  if (/[#/:?]/.test(pass)) fail('The password has # / : or ? in it. Change them to %23 %2F %3A %3F, or use a letters-and-numbers password.');
  if (/%(?![0-9A-Fa-f]{2})/.test(pass)) fail('The password has a % sign. Write it as %25.');
  if (!/\.mongodb\.net$/.test(host)) fail('The cluster address should end in .mongodb.net. Copy it again from Atlas -> Connect -> Drivers.');
  if (!problems) ok('The connection string looks correctly written');
}

if (problems) {
  console.log(`\nFix the ${problems} problem(s) marked XX, save .env (Ctrl + S) and run this again.\n`);
  process.exit(1);
}

// 3. Can we actually connect?
console.log('\n3. Connecting to MongoDB Atlas (up to 15 seconds)');
const { MongoClient } = require('mongodb');
const dbName = process.env.DB_NAME || 'afterschool';
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });

(async () => {
  try {
    await client.connect();
    await client.db('admin').command({ ping: 1 });
    ok('Connected and logged in');
    const count = await client.db(dbName).collection('lesson').countDocuments();
    if (count > 0) ok(`Found ${count} lessons in ${dbName}.lesson`);
    else bad(`Connected, but ${dbName}.lesson has no lessons. Check the database is called "${dbName}" and the collection "lesson".`);
    console.log('\nAll good. Now run:  npm start\n');
  } catch (err) {
    const msg = err.message || String(err);
    bad(msg);
    console.log('');
    if (/bad auth|authentication failed/i.test(msg)) {
      console.log('   Atlas found your cluster but said the username or password is wrong:');
      console.log('   - Use the DATABASE USER from Security -> Database Access, not your Atlas website login.');
      console.log('   - The username must match exactly, capitals included.');
      console.log('   - Reset it: Edit -> Edit Password -> Autogenerate -> Copy -> Update User, then WAIT 1-2 minutes.');
      console.log('   - Paste the new password into .env, save with Ctrl + S, run this again.');
    } else if (/querySrv|ENOTFOUND|EBADNAME|ENODATA/i.test(msg)) {
      console.log('   The cluster address cannot be found. Copy the whole string again from Atlas -> Connect -> Drivers.');
    } else if (/timed out|ETIMEDOUT|ECONNREFUSED|Server selection/i.test(msg)) {
      console.log('   Atlas did not answer. Usually one of these:');
      console.log('   - Atlas -> Security -> Network Access: add 0.0.0.0/0 (Allow Access from Anywhere).');
      console.log('   - School or office Wi-Fi often blocks MongoDB. Try your phone hotspot.');
    }
    console.log('');
    process.exitCode = 1;
  } finally {
    await client.close().catch(() => {});
  }
})();
