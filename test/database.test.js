import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from '../database.js';

test('database uses WAL on disk and keeps in-memory databases in memory',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'historia-db-test-'));
 let diskDb,memoryDb;
 try {
  diskDb=await new Database(path.join(directory,'bot.db')).init();
  assert.equal((await diskDb.db.get('PRAGMA journal_mode')).journal_mode,'wal');
  assert.equal((await diskDb.db.get('PRAGMA synchronous')).synchronous,1);
  assert.equal((await diskDb.db.get('PRAGMA temp_store')).temp_store,2);

  memoryDb=await new Database(':memory:').init();
  assert.equal((await memoryDb.db.get('PRAGMA journal_mode')).journal_mode,'memory');
 } finally {
  await memoryDb?.close();
  await diskDb?.close();
  await rm(directory,{recursive:true,force:true});
 }
});
