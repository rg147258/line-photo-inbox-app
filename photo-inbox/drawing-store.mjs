import path from 'node:path';
import {existsSync, mkdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

export function openDrawingStore(appData, create = false) {
  const folder = path.join(appData, 'drawings'), filename = path.join(folder, 'catalog.sqlite');
  if (!create && !existsSync(filename)) return null;
  mkdirSync(folder, {recursive: true});
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      'PRAGMA auto_vacuum=FULL; PRAGMA journal_mode=DELETE; ' +
      'CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT);' +
      'CREATE TABLE IF NOT EXISTS indexes (key TEXT PRIMARY KEY, original BLOB, preview BLOB);' +
      'CREATE TABLE IF NOT EXISTS grants (user TEXT, site TEXT, name TEXT, PRIMARY KEY (user, site));' +
      'CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, expires INTEGER);' +
      'CREATE INDEX IF NOT EXISTS events_expire ON events(expires);'
    );
  } catch (error) {
    db.close();
    throw error;
  }
  const read = (name, fallback) => {
    const row = db.prepare('SELECT value FROM settings WHERE name=?').get(name);
    return row ? JSON.parse(row.value) : fallback;
  };
  const write = (name, value) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(name, JSON.stringify(value));
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    config: () => read('config', {enabled: false, root: null}),
    saveConfig: config => write('config', config),
    catalog: () => read('catalog', null),
    cacheBytes: () => read('size', 0),
    saveCatalog({catalog, images, total}) {
      transaction(() => {
        db.exec('DELETE FROM indexes');
        const add = db.prepare('INSERT INTO indexes VALUES (?, ?, ?)');
        for (const image of images) add.run(image.key, image.original, image.preview);
        write('catalog', catalog);
        write('size', total);
      });
    },
    image(key, preview) {
      return db.prepare(preview ? 'SELECT preview AS bytes FROM indexes WHERE key=?' : 'SELECT original AS bytes FROM indexes WHERE key=?').get(key)?.bytes;
    },
    grants: user => db.prepare('SELECT site, name FROM grants WHERE user=?').all(user),
    grant(user, sites) {
      transaction(() => {
        db.prepare('DELETE FROM grants WHERE user=?').run(user);
        const add = db.prepare('INSERT INTO grants VALUES (?, ?, ?)');
        for (const site of sites) add.run(user, site.id, site.name);
      });
    },
    seen: id => !!db.prepare('SELECT 1 FROM events WHERE id=?').get(id),
    mark: (id, expires) => db.prepare('INSERT OR IGNORE INTO events VALUES (?, ?)').run(id, expires),
    cleanup: now => db.prepare('DELETE FROM events WHERE expires<=?').run(now),
    close: () => db.close()
  };
}
