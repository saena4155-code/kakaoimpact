const fs=require("node:fs");
const { openDatabase }=require("../backend/database");
const { replayDeletions }=require("../backend/account-withdrawal");

const [mode,database,journal]=process.argv.slice(2);
if (!["export","replay"].includes(mode) || !database || !journal || !fs.existsSync(database)) {
  throw Error("Usage: node server/tools/withdrawal-ledger.js export|replay <existing SQLite file> <private journal>");
}
const db=openDatabase(database);
try {
  if (mode==="export") {
    const entries=db.all("SELECT user_id AS userId,successor_id AS successor,archive_id AS archiveId,deleted_at AS deletedAt FROM mobile_deletion_records ORDER BY deleted_at, rowid");
    fs.writeFileSync(journal,JSON.stringify(entries),{flag:"wx",mode:0o600});
    console.log("Deletion records exported:",entries.length);
  } else {
    console.log("Deletion records applied:",replayDeletions(db,JSON.parse(fs.readFileSync(journal,"utf8"))));
  }
} finally { db.close(); }
