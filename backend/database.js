'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

function openDatabase(filename = process.env.DATABASE_PATH || path.join(__dirname, '../data/finpilot.sqlite')) {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, currency TEXT NOT NULL,
      manager_limit_cents INTEGER NOT NULL DEFAULT 500000 CHECK(manager_limit_cents>=0)
    );
    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), name TEXT NOT NULL COLLATE NOCASE,
      monthly_budget_cents INTEGER NOT NULL DEFAULT 0 CHECK(monthly_budget_cents>=0), UNIQUE(org_id,name), UNIQUE(id,org_id)
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL, password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','finance_manager','accountant','department_manager','employee','viewer')),
      department_id TEXT, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      must_change_password INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
      UNIQUE(id,org_id), FOREIGN KEY(department_id,org_id) REFERENCES departments(id,org_id)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), csrf_token TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id),
      kind TEXT NOT NULL CHECK(kind IN ('expense','journal')), direction TEXT NOT NULL CHECK(direction IN ('expense','income')),
      department_id TEXT NOT NULL, vendor TEXT NOT NULL, category TEXT NOT NULL,
      reference TEXT NOT NULL COLLATE NOCASE, source_reference TEXT NOT NULL, description TEXT NOT NULL,
      record_date TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0 AND amount_cents<=1000000000),
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Rejected')),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, decided_by TEXT, decided_at TEXT, decision_note TEXT,
      UNIQUE(org_id,reference), UNIQUE(id,org_id),
      FOREIGN KEY(department_id,org_id) REFERENCES departments(id,org_id),
      FOREIGN KEY(created_by,org_id) REFERENCES users(id,org_id), FOREIGN KEY(decided_by,org_id) REFERENCES users(id,org_id)
    );
    CREATE TABLE IF NOT EXISTS journals (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), record_id TEXT NOT NULL UNIQUE,
      posted_at TEXT NOT NULL, UNIQUE(id,org_id), FOREIGN KEY(record_id,org_id) REFERENCES records(id,org_id)
    );
    CREATE TABLE IF NOT EXISTS journal_lines (
      id INTEGER PRIMARY KEY, journal_id TEXT NOT NULL REFERENCES journals(id),
      account TEXT NOT NULL CHECK(account IN ('cash','revenue','expense','accounts_payable')),
      debit_cents INTEGER NOT NULL DEFAULT 0, credit_cents INTEGER NOT NULL DEFAULT 0,
      CHECK(debit_cents>=0 AND credit_cents>=0 AND ((debit_cents>0 AND credit_cents=0) OR (credit_cents>0 AND debit_cents=0)))
    );
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), actor_id TEXT REFERENCES users(id),
      action TEXT NOT NULL, target_id TEXT, detail TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS records_org_date ON records(org_id,record_date);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS audit_org ON audit_events(org_id,id DESC);
    CREATE TRIGGER IF NOT EXISTS records_final_immutable BEFORE UPDATE ON records WHEN OLD.status!='Pending'
      BEGIN SELECT RAISE(ABORT,'Final financial records are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS records_content_immutable BEFORE UPDATE ON records
      WHEN NEW.id!=OLD.id OR NEW.org_id!=OLD.org_id OR NEW.kind!=OLD.kind OR NEW.direction!=OLD.direction
      OR NEW.department_id!=OLD.department_id OR NEW.vendor!=OLD.vendor OR NEW.category!=OLD.category
      OR NEW.reference!=OLD.reference OR NEW.source_reference!=OLD.source_reference OR NEW.description!=OLD.description
      OR NEW.record_date!=OLD.record_date OR NEW.amount_cents!=OLD.amount_cents OR NEW.created_by!=OLD.created_by OR NEW.created_at!=OLD.created_at
      BEGIN SELECT RAISE(ABORT,'Submitted financial content is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS records_no_delete BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'Financial records cannot be deleted'); END;
    CREATE TRIGGER IF NOT EXISTS journal_no_update BEFORE UPDATE ON journals BEGIN SELECT RAISE(ABORT,'Posted journals are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS journal_no_delete BEFORE DELETE ON journals BEGIN SELECT RAISE(ABORT,'Posted journals cannot be deleted'); END;
    CREATE TRIGGER IF NOT EXISTS line_no_update BEFORE UPDATE ON journal_lines BEGIN SELECT RAISE(ABORT,'Posted lines are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS line_no_delete BEFORE DELETE ON journal_lines BEGIN SELECT RAISE(ABORT,'Posted lines cannot be deleted'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'Audit events are append only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT,'Audit events are append only'); END;
    PRAGMA user_version=1;
  `);
  if(filename!==':memory:') { try { fs.chmodSync(filename,0o600); } catch {} }
  return db;
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result=fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function audit(db, orgId, actorId, action, targetId, detail) {
  db.prepare('INSERT INTO audit_events(org_id,actor_id,action,target_id,detail,created_at) VALUES(?,?,?,?,?,?)')
    .run(orgId,actorId,action,targetId,detail,new Date().toISOString());
}
module.exports={openDatabase,transaction,audit};
