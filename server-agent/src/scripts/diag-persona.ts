/* One-off: list Agent docs (key/owner/name/greeting-head) + resolve live persona per line. */
import mongoose, { Schema } from "mongoose";
import { ownerIdForLine, loadPersona } from "../sessions/agent-tools/store.js";
import { ensureMongo } from "../sessions/mongo.js";

const LocalAgent =
  mongoose.models.DiagAgent ??
  mongoose.model("DiagAgent", new Schema({}, { collection: "agents", strict: false }));

async function main() {
  await ensureMongo();
  const docs = (await LocalAgent.find({}).select("key ownerId name greeting").lean()) as {
    key?: string; ownerId?: string; name?: string; greeting?: string;
  }[];
  console.log("=== Agent docs ===");
  for (const d of docs) {
    console.log(`key=${d.key} owner=${d.ownerId ?? "-"} name=${d.name} greet=${String(d.greeting ?? "").slice(0, 60)}`);
  }
  const lines = process.argv.slice(2);
  for (const line of lines) {
    const owner = await ownerIdForLine(line).catch(() => null);
    const p = await loadPersona(line).catch(() => null);
    console.log(`=== line ${line} -> owner=${owner} persona=${p?.name} greet=${String(p?.greeting ?? "").slice(0, 60)}`);
  }
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
