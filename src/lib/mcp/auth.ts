import type { Firestore } from "firebase-admin/firestore";
import { AdminNotConfiguredError, getAdminAuth, getAdminDb, isAdminCredentialError } from "@/lib/firebase-admin";
import { parseManagePermissions, type PermissionSubject } from "@/lib/permissions";

export interface McpCaller extends PermissionSubject {
  companyID: string;
  employeeDocID: string;
  name: string;
  email: string;
  /**
   * The caller's own Firebase ID token, forwarded to callable functions.
   * Absent for OAuth (bot) callers, who get one minted for their uid on demand.
   */
  idToken?: string;
}

export class McpAuthError extends Error {
  constructor(
    readonly status: 401 | 403 | 503,
    message: string
  ) {
    super(message);
    this.name = "McpAuthError";
  }
}

export interface EmployeeRecord {
  companyID: string;
  docID: string;
  data: Record<string, unknown>;
}

export interface McpAuthDeps {
  /** Must reject expired, malformed or revoked tokens. */
  verifyIdToken(token: string): Promise<{ uid: string; email?: string }>;
  findEmployee(uid: string): Promise<EmployeeRecord | null>;
}

export function bearerToken(authorization: string | null | undefined): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? "");
  return match ? match[1] : null;
}

/**
 * Identifies the caller from a Firebase ID token and loads their employee
 * record the way the iOS app does at sign-in. Every MCP request goes through
 * here; there is no shared key and no default company.
 */
export async function authenticateMcpCaller(authorization: string | null, deps: McpAuthDeps): Promise<McpCaller> {
  const token = bearerToken(authorization);
  if (!token) throw new McpAuthError(401, "Missing bearer token. Send a Firebase ID token for an inventory user.");

  let decoded: { uid: string; email?: string };
  try {
    decoded = await deps.verifyIdToken(token);
  } catch (err) {
    if (err instanceof AdminNotConfiguredError) throw new McpAuthError(503, err.message);
    if (isAdminCredentialError(err)) throw new McpAuthError(503, "Firebase Admin credentials on this server were rejected.");
    throw new McpAuthError(401, "Invalid, expired or revoked Firebase ID token.");
  }

  let record: EmployeeRecord | null;
  try {
    record = await deps.findEmployee(decoded.uid);
  } catch (err) {
    if (err instanceof McpAuthError) throw err;
    if (err instanceof AdminNotConfiguredError) throw new McpAuthError(503, err.message);
    throw new McpAuthError(503, "Could not load the employee record.");
  }
  return { ...activeCallerFromEmployee(decoded.uid, decoded.email, record), idToken: token };
}

/**
 * The caller an employee record describes, or 403 when there is no record or
 * it is deactivated. Firebase and OAuth callers both go through here, so both
 * get the same identity and permissions.
 */
export function activeCallerFromEmployee(uid: string, fallbackEmail: string | undefined, record: EmployeeRecord | null): McpCaller {
  if (!record) throw new McpAuthError(403, "This account is not an employee of any company.");
  if (record.data.isActive === false) throw new McpAuthError(403, "This account has been deactivated.");

  const data = record.data;
  const isAdmin = data.isAdmin === true;
  return {
    uid,
    companyID: record.companyID,
    employeeDocID: record.docID,
    name: typeof data.name === "string" && data.name ? data.name : fallbackEmail ?? "Unknown User",
    email: typeof data.email === "string" ? data.email : fallbackEmail ?? "",
    isAdmin,
    isManager: !isAdmin && data.isManager === true,
    managePermissions: parseManagePermissions(data),
    officeIDs: Array.isArray(data.officeIDs) ? data.officeIDs.filter((v): v is string => typeof v === "string") : [],
  };
}

const EMPLOYEE_PATH = /^companies\/([^/]+)\/Employees\/([^/]+)$/;

/**
 * LoginView's lookup order: userCompanyIndex/{uid}, then Employees.uid across
 * every company. The index is client-writable, so a hit only counts if the
 * employee document in that company belongs to this uid. The collection-group
 * query always runs: a uid with Employees documents in more than one company
 * gets 403 even when the index names one of them.
 */
export async function findEmployeeForUid(db: Firestore, uid: string): Promise<EmployeeRecord | null> {
  const belongs = (docID: string, data: Record<string, unknown>) => (data.uid ?? docID) === uid;

  const [index, group] = await Promise.all([
    db.collection("userCompanyIndex").doc(uid).get(),
    db.collectionGroup("Employees").where("uid", "==", uid).get(),
  ]);
  const matches: EmployeeRecord[] = group.docs.flatMap((d) => {
    const m = EMPLOYEE_PATH.exec(d.ref.path);
    return m ? [{ companyID: m[1], docID: d.id, data: d.data() }] : [];
  });

  let indexed: EmployeeRecord | null = null;
  const indexedCompany = index.data()?.companyID;
  if (typeof indexedCompany === "string" && indexedCompany) {
    const direct = await db.collection("companies").doc(indexedCompany).collection("Employees").doc(uid).get();
    if (direct.exists && belongs(direct.id, direct.data() ?? {})) {
      indexed = { companyID: indexedCompany, docID: direct.id, data: direct.data() ?? {} };
    } else {
      indexed = matches.find((m) => m.companyID === indexedCompany) ?? null;
    }
  }

  const companies = new Set(matches.map((m) => m.companyID));
  if (indexed) companies.add(indexed.companyID);
  if (companies.size > 1) throw new McpAuthError(403, "This account is linked to more than one company.");
  return indexed ?? matches[0] ?? null;
}

export function adminAuthDeps(): McpAuthDeps {
  return {
    verifyIdToken: async (token) => {
      const decoded = await getAdminAuth().verifyIdToken(token, true);
      return { uid: decoded.uid, email: decoded.email };
    },
    findEmployee: (uid) => findEmployeeForUid(getAdminDb(), uid),
  };
}
