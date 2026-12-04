import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";

test("historical reactivation is Admin-only, atomic, identity-preserving and never authorizes submission", async () => {
  const bin = process.env.PG_BINDIR ?? dirname(realpathSync(
    execFileSync("sh", ["-c", "command -v psql"], { encoding: "utf8" }).trim(),
  ));
  const dir = mkdtempSync(join(tmpdir(), "legacy-reactivation-"));
  const args = ["-h", dir, "-p", "16550", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"];
  const sql = text => execFileSync(join(bin, "psql"), args, {
    input: text, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
  }).trim();
  const original = JSON.stringify({
    createdAt: "2026-09-01T10:00:00Z", status: "failed",
    payload: { dispatchId: 7, farmerId: 8, pendingFacePhotoUri: "file:///historical.jpg" },
  });
  const evidence = "Verified signed capture register with the original officer.";
  const reason = "Approved account review permits restoration for personal sign-in.";
  const call = (actor = 90, owner = 11, record = original) =>
    `SELECT reactivate_legacy_pod_owner(${actor},${owner},0,'${record}','${evidence}','${reason}');`;
  let started = false;
  try {
    execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "postgres", "-A", "trust"], { stdio: "pipe" });
    execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "log"),
      "-o", `-F -k ${dir} -p 16550 -c listen_addresses=''`, "-w", "start"], { stdio: "pipe" });
    started = true;
    sql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
      CREATE TABLE public.users(id integer PRIMARY KEY, username text, full_name text, email text, role text, is_active boolean);
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, email text, role text, is_active boolean);
      CREATE TABLE public.audit_logs(id serial PRIMARY KEY, user_id integer, username text, action text,
        module text, description text, entity_type text, entity_id integer, metadata text);
      INSERT INTO users VALUES
        (90,'admin','Admin','admin@example.test','Admin',true),
        (91,'manager','Manager','pm@example.test','ProjectManager',true),
        (92,'disabled-admin','Disabled','disabled@example.test','Admin',false),
        (11,'historical','Original officer','owner@example.test','FieldOfficer',false),
        (12,'viewer','Viewer','viewer@example.test','Viewer',false);
      INSERT INTO profiles VALUES ('00000000-0000-0000-0000-000000000011','owner@example.test','FieldOfficer',false);
      INSERT INTO auth.users SELECT id,email FROM profiles;
    `);
    const migration = readFileSync("supabase/migrations/20261204010000_legacy_owner_reactivation.sql", "utf8");
    sql(migration);
    sql(migration); // forward migration can be retried safely
    for (const role of ["anon", "authenticated"]) {
      assert.throws(() => sql(`SET ROLE ${role}; ${call()}`), /permission denied/);
    }
    for (const actor of [91, 92, 11, 999]) assert.throws(() => sql(call(actor)), /Forbidden/);
    assert.throws(() => sql(call(90, 12)), /Cannot reactivate/);
    assert.throws(() => sql(call(90, 999)), /Cannot reactivate/);
    for (const record of ["{}", '{"payload":{},"status":"synced","createdAt":"2026-01-01"}', "null"]) {
      assert.throws(() => sql(call(90, 11, record)), /Invalid recovery/);
    }
    assert.throws(() => sql(call().replace(reason, "short")), /Invalid recovery/);
    sql("UPDATE profiles SET role='Admin';");
    assert.throws(() => sql(call()), /Cannot reactivate/);
    sql("UPDATE profiles SET role='FieldOfficer'; DELETE FROM auth.users;");
    assert.throws(() => sql(call()), /Cannot reactivate/);
    sql("INSERT INTO auth.users SELECT id,email FROM profiles;");
    sql("INSERT INTO users VALUES (13,'duplicate','Duplicate','OWNER@example.test','FieldOfficer',false);");
    assert.throws(() => sql(call()), /ambiguous/);
    sql("DELETE FROM users WHERE id=13;");
    sql("INSERT INTO profiles VALUES ('00000000-0000-0000-0000-000000000013','OWNER@example.test','FieldOfficer',false);");
    assert.throws(() => sql(call()), /ambiguous/);
    sql("DELETE FROM profiles WHERE id='00000000-0000-0000-0000-000000000013';");
    assert.equal(sql("SELECT count(*) FROM audit_logs;"), "0");
    // Failure to store the mandatory audit rolls back BOTH access changes.
    sql("ALTER TABLE audit_logs ADD CONSTRAINT reject_reactivation CHECK (action <> 'REACTIVATE_LEGACY_POD_OWNER');");
    assert.throws(() => sql(call()), /reject_reactivation/);
    assert.equal(sql("SELECT is_active FROM users WHERE id=11;"), "f");
    assert.equal(sql("SELECT is_active FROM profiles;"), "f");
    sql("ALTER TABLE audit_logs DROP CONSTRAINT reject_reactivation;");
    const exec = promisify(execFile);
    const attempts = await Promise.allSettled(Array.from({ length: 4 }, () =>
      exec(join(bin, "psql"), [...args, "-c", call()])));
    assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
    assert.equal(sql("SELECT count(*) FROM audit_logs;"), "1");
    assert.equal(sql("SELECT is_active FROM users WHERE id=11;"), "t");
    assert.equal(sql("SELECT is_active FROM profiles;"), "t");
    const audit = JSON.parse(sql("SELECT row_to_json(a) FROM audit_logs a;"));
    const meta = JSON.parse(audit.metadata);
    assert.equal(audit.user_id, 90);
    assert.equal(audit.action, "REACTIVATE_LEGACY_POD_OWNER");
    assert.equal(meta.ownerUserId, 11);
    assert.equal(meta.mediaOwnerUserId, 11);
    assert.equal(meta.recordJson, original);
    assert.equal(meta.recordSha256, createHash("sha256").update(original).digest("hex"));
    assert.equal(meta.evidence, evidence);
    assert.equal(meta.reason, reason);
    assert.equal(meta.previousUserActive, false);
    assert.equal(meta.previousProfileActive, false);
    assert.equal(meta.importAuthorized, false);
    assert.equal(sql("SELECT count(*) FROM audit_logs WHERE action='AUTHORIZE_LEGACY_RECOVERY';"), "0");
    assert.equal(sql("SELECT username||':'||role FROM users WHERE id=11;"), "historical:FieldOfficer");
    assert.throws(() => sql(call()), /already active/); // lost response cannot duplicate access grants
    // A profile-only deactivation must also be restorable without replacing identity.
    sql("UPDATE profiles SET is_active=false;");
    const receipt = JSON.parse(sql(`SET ROLE service_role; ${call()}`).split("\n").at(-1));
    assert.equal(receipt.ownerUserId, 11);
    assert.equal(receipt.reactivatedByUserId, 90);
    assert.equal(receipt.importAuthorized, false);
    assert.equal(receipt.token, undefined);
    assert.equal(sql("SELECT count(*) FROM users;"), "5");
    assert.equal(sql("SELECT count(*) FROM profiles;"), "1");
  } finally {
    if (started) execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"], { stdio: "pipe" });
    rmSync(dir, { recursive: true, force: true });
  }
});
