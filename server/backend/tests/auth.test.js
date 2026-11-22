const test = require("node:test");
const assert = require("node:assert/strict");
const { createAuth, passwordHash, verifyPassword, validateSignupPassword } = require("../auth");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../database");
function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-auth-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  return {
    db,
    done() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
test("password hashes are salted and verifiable", async () => {
  const a = await passwordHash("safe password 123"),
    b = await passwordHash("safe password 123");
  assert.notEqual(a, b);
  assert.equal(await verifyPassword("safe password 123", a), true);
  assert.equal(await verifyPassword("wrong", a), false);
});
test("signup requires 8 to 15 characters with three letters, three digits and a symbol", () => {
  for (const password of ["Abc123!", "Abc123!Def456789", "Ab12345!", "Abc12!!!", "Abcd1234", "Abc123한!", "Abc 123!", "PASSWORD123!"]) {
    assert.throws(() => validateSignupPassword(password, "example@example.com"), { status: 400 });
  }
  for (const password of ["bcd367_!", "River123!Stones", "River123^", "Bcd367@!"]) {
    assert.doesNotThrow(() => validateSignupPassword(password, "example@example.com"));
  }
});
test("register login me logout and duplicate protection", async () => {
  const t = tempDb();
  const auth = createAuth(t.db);
  const a = await auth.register({ email: " Test@Example.com ", password: "River123!Stone", nickname: "전시애호가" });
  assert.equal(a.user.email, "test@example.com");
  assert.equal(auth.current(a.token).id, a.user.id);
  assert.equal(JSON.stringify(a).includes("password_hash"), false);
  await assert.rejects(
    auth.register({ email: "test@example.com", password: "River123!Stone", nickname: "전시애호가" }),
    { status: 409 },
  );
  await assert.rejects(auth.login({ email: "test@example.com", password: "bad" }), { status: 401 });
  const b = await auth.login({ email: "test@example.com", password: "River123!Stone" });
  assert.equal(auth.current(b.token).id, a.user.id);
  auth.logout(b.token);
  assert.equal(auth.current(b.token), null);
  t.done();
});
