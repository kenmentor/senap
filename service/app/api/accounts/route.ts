import { NextResponse } from "next/server";
import { dbConnect, docId } from "@/lib/db/mongoose";
import { LinkedAccount } from "@/lib/db/models/LinkedAccount";
import { sessionUser, signedOut } from "@/lib/auth-helpers";

function dbError() {
  return NextResponse.json(
    { error: "Database is offline. Start MongoDB (docker start senap-mongo) and retry." },
    { status: 503 }
  );
}

export async function GET() {
  const me = await sessionUser();
  if (!me) return signedOut();
  try {
    await dbConnect();
    const docs = await LinkedAccount.find({ ownerId: me.id }).sort({ createdAt: 1 }).lean();
    // NOTE: never seed here — auto-creating a record when the collection is
    // empty is what made deleted accounts reappear on reload.
    return NextResponse.json(docs.map((d) => docId(d)));
  } catch {
    return dbError();
  }
}

export async function POST(req: Request) {
  const me = await sessionUser();
  if (!me) return signedOut();
  try {
    await dbConnect();
    const b = await req.json();
    if (!b?.number?.trim()) return NextResponse.json({ error: "Number is required." }, { status: 400 });
    const engineId = String(b.engineId || b.number).trim();
    // Idempotent: a double-clicked "Done" (or a retried request) must not
    // create two records. Same owner + engineId reuses the existing row.
    const existing = await LinkedAccount.findOne({ ownerId: me.id, engineId }).lean();
    if (existing) return NextResponse.json(docId(existing), { status: 200 });
    // Isolation: a device NAME taken in a different workspace cannot be
    // reused here — the same name would merge two owners' lines. Pick a
    // different device name and link again; possession is proven by the scan.
    const taken = (await LinkedAccount.findOne({ engineId, ownerId: { $ne: me.id } })
      .select("_id ownerId")
      .lean()) as { _id: unknown; ownerId?: unknown } | null;
    if (taken && String(taken.ownerId ?? "")) {
      return NextResponse.json({ error: "That device name is already used in another workspace. Use a different device name and link again." }, { status: 409 });
    }
    // Ownerless legacy row for this engine: adopt it into this workspace.
    if (taken) {
      const claimed = await LinkedAccount.findByIdAndUpdate(
        String(taken._id),
        { $set: { ownerId: me.id, number: String(b.number).trim(), name: String(b.name || "Nala Phones").trim() || "Nala Phones", linkedAt: String(b.linkedAt || "Today"), unlinked: Boolean(b.unlinked ?? false) } },
        { new: true },
      ).lean();
      if (claimed) return NextResponse.json(docId(claimed as unknown as { _id: unknown }), { status: 200 });
    }
    const doc = await LinkedAccount.create({
      ownerId: me.id,
      number: String(b.number).trim(),
      name: String(b.name || "Nala Phones").trim() || "Nala Phones",
      linkedAt: String(b.linkedAt || "Today"),
      engineId,
      unlinked: Boolean(b.unlinked ?? false)
    });
    return NextResponse.json(docId(doc.toObject()), { status: 201 });
  } catch {
    return dbError();
  }
}
