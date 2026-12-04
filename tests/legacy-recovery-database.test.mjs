import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

// Isolated PostgreSQL, never DATABASE_URL or the application's Supabase.
test("recovery acknowledgements enforce ownership, monotonic stages, audit atomicity and concurrent idempotency", async () => {
  const bin = process.env.PG_BINDIR ?? dirname(realpathSync(
    execFileSync("sh", ["-c", "command -v psql"], { encoding: "utf8" }).trim(),
  ));
  const dir = mkdtempSync(join(tmpdir(), "recovery-db-"));
  const args = ["-h", dir, "-p", "16549", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"];
  const sql = text => execFileSync(join(bin, "psql"), args, { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  let started = false;
  try {
    execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "postgres", "-A", "trust"], { stdio: "pipe" });
    execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "log"), "-o", `-F -k ${dir} -p 16549 -c listen_addresses=''`, "-w", "start"], { stdio: "pipe" });
    started = true;
    sql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE users(id integer PRIMARY KEY, username text, role text, is_active boolean);
      CREATE TABLE audit_logs(id serial PRIMARY KEY, user_id integer, username text, action text,
        module text, description text, entity_type text, entity_id integer, metadata text);
      CREATE TABLE pod(id integer PRIMARY KEY, field_officer_id integer, dispatch_id integer, farmer_id integer, submission_key text);
      INSERT INTO users VALUES (90,'supervisor','Admin',true),(11,'owner','FieldOfficer',true),(12,'other','FieldOfficer',true);
      INSERT INTO audit_logs(id,user_id,action,metadata) VALUES (103,90,'AUTHORIZE_LEGACY_RECOVERY',
        '{"ownerUserId":11,"recordSha256":"abc","recordJson":"{\\"payload\\":{\\"dispatchId\\":7,\\"farmerId\\":8}}"}');
      INSERT INTO pod VALUES (501,11,7,8,'legacy-recovery:103'), (502,12,7,8,'other'), (503,11,7,9,'legacy-recovery:103');
    `);
    const migration = readFileSync("supabase/migrations/20261204000000_legacy_recovery_acknowledgements.sql", "utf8");
    sql(migration);
    sql(migration); // safe to apply again
    const ack = (actor, pod = "NULL", device = "device-installation-0001") =>
      `SELECT acknowledge_legacy_pod_recovery(103,'${device}',${actor},${pod});`;
    assert.throws(() => sql(ack(12)), /Forbidden/);
    assert.throws(() => sql(ack(11, 501)), /Import acknowledgement required/);
    assert.throws(() => sql(`SET ROLE authenticated; ${ack(11)}`), /permission denied/);
    assert.throws(() => sql("SET ROLE authenticated; SELECT * FROM legacy_pod_recovery_imports;"), /permission denied/);
    assert.equal(sql("SELECT count(*) FROM legacy_pod_recovery_imports;"), "0");
    const exec = promisify(execFile);
    await Promise.all(Array.from({ length: 5 }, () => exec(join(bin, "psql"), [...args, "-c", ack(90)])));
    assert.equal(sql("SELECT count(*) FROM audit_logs WHERE action='IMPORT_LEGACY_RECOVERY';"), "1");
    assert.equal(sql("SELECT count(*) FROM legacy_pod_recovery_imports WHERE pod_id IS NULL;"), "1");
    assert.throws(() => sql(ack(90, 501)), /Forbidden/); // approval is not submission
    assert.throws(() => sql(ack(11, 502)), /does not match/);
    assert.throws(() => sql(ack(11, 503)), /does not match/);
    // A failed audit write rolls back the stage change in the same transaction.
    sql("ALTER TABLE audit_logs ADD CONSTRAINT test_audit_failure CHECK (action <> 'SYNC_LEGACY_RECOVERY');");
    assert.throws(() => sql(ack(11, 501)), /test_audit_failure/);
    assert.equal(sql("SELECT count(*) FROM legacy_pod_recovery_imports WHERE pod_id IS NOT NULL;"), "0");
    sql("ALTER TABLE audit_logs DROP CONSTRAINT test_audit_failure;");
    await Promise.all(Array.from({ length: 5 }, () => exec(join(bin, "psql"), [...args, "-c", ack(11, 501)])));
    sql(ack(90)); // late import retry never downgrades sync
    assert.equal(sql("SELECT count(*) FROM audit_logs WHERE action='SYNC_LEGACY_RECOVERY';"), "1");
    assert.equal(sql("SELECT pod_id FROM legacy_pod_recovery_imports;"), "501");
    sql(ack(90, "NULL", "device-installation-0002"));
    assert.equal(sql("SELECT count(*) FROM legacy_pod_recovery_imports;"), "2");
    assert.equal(sql("SELECT count(*) FROM legacy_pod_recovery_imports WHERE pod_id IS NULL;"), "1");
    sql("UPDATE users SET is_active=false WHERE id=11;");
    assert.throws(() => sql(ack(11, 501)), /Forbidden/);
  } finally {
    if (started) execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"], { stdio: "pipe" });
    rmSync(dir, { recursive: true, force: true });
  }
});
