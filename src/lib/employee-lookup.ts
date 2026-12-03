import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  setDoc,
  Timestamp,
  where,
  type DocumentSnapshot,
} from "firebase/firestore";
import { db } from "@/lib/firebase";

export interface EmployeeRecord {
  companyID: string;
  id: string;
  data: Record<string, unknown>;
}

async function findInCompany(companyID: string, uid: string): Promise<EmployeeRecord | null> {
  const byId: DocumentSnapshot = await getDoc(doc(db, "companies", companyID, "Employees", uid));
  if (byId.exists()) return { companyID, id: byId.id, data: byId.data() };
  const snap = await getDocs(
    query(collection(db, "companies", companyID, "Employees"), where("uid", "==", uid), limit(1))
  );
  const hit = snap.docs[0];
  return hit ? { companyID, id: hit.id, data: hit.data() } : null;
}

/**
 * Finds the signed-in user's Employees record the way iOS LoginView does:
 * the cached company first, then userCompanyIndex/{uid}, then a
 * collectionGroup query on `uid`.
 */
export async function findEmployeeRecord(uid: string, cachedCompanyID?: string | null): Promise<EmployeeRecord | null> {
  const tried = new Set<string>();
  const attempt = async (companyID: string | null | undefined) => {
    if (!companyID || tried.has(companyID)) return null;
    tried.add(companyID);
    try {
      return await findInCompany(companyID, uid);
    } catch {
      return null;
    }
  };

  const cached = await attempt(cachedCompanyID);
  if (cached) return cached;

  try {
    const index = await getDoc(doc(db, "userCompanyIndex", uid));
    const indexed = await attempt(index.exists() ? (index.data().companyID as string | undefined) : null);
    if (indexed) return indexed;
  } catch {
    // Index is a cache; fall through to the collectionGroup lookup.
  }

  const group = await getDocs(query(collectionGroup(db, "Employees"), where("uid", "==", uid), limit(1)));
  const hit = group.docs[0];
  const companyID = hit?.ref.parent.parent?.id;
  if (!hit || !companyID) return null;
  return { companyID, id: hit.id, data: hit.data() };
}

/** Refreshes the uid → company index, as iOS does after every successful login. */
export async function rememberCompany(uid: string, companyID: string): Promise<void> {
  try {
    await setDoc(doc(db, "userCompanyIndex", uid), { companyID, updatedAt: Timestamp.now() }, { merge: true });
  } catch {
    // Best effort only.
  }
}
