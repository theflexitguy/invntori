/**
 * Creating an employee is two writes that cannot share a transaction: the
 * Firebase Auth account, then the Firestore records. If the records fail, the
 * account is deleted so a retry is not blocked by "email already exists".
 */

/** A sign-in account that has just been created and whose records are not written yet. */
export interface CreatedAccount {
  uid: string;
  /** Deletes the account. Only called when the records could not be written. */
  remove(): Promise<void>;
  /** Called last, whatever happened (e.g. signs the secondary client app out). */
  release?(): Promise<void>;
}

export interface ProvisionSteps {
  createAccount(): Promise<CreatedAccount>;
  writeRecords(uid: string): Promise<void>;
}

export type ProvisionResult =
  | { ok: true; uid: string }
  | { ok: false; stage: "account"; error: unknown }
  /** `orphanedUid` is set when the account could not be deleted after the records failed. */
  | { ok: false; stage: "records"; error: unknown; orphanedUid?: string };

export async function provisionEmployee(steps: ProvisionSteps): Promise<ProvisionResult> {
  let account: CreatedAccount;
  try {
    account = await steps.createAccount();
  } catch (error) {
    return { ok: false, stage: "account", error };
  }
  try {
    await steps.writeRecords(account.uid);
    return { ok: true, uid: account.uid };
  } catch (error) {
    try {
      await account.remove();
      return { ok: false, stage: "records", error };
    } catch {
      return { ok: false, stage: "records", error, orphanedUid: account.uid };
    }
  } finally {
    await account.release?.().catch(() => undefined);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/** What to tell the operator when the records step failed. */
export function recordsFailureMessage(result: Extract<ProvisionResult, { stage: "records" }>): string {
  const cause = `could not save the employee record (${errorMessage(result.error)})`;
  return result.orphanedUid
    ? `${cause}, and the sign-in account it created (uid ${result.orphanedUid}) could not be removed; delete it in Firebase Authentication before retrying`
    : `${cause}; the sign-in account was removed, so it is safe to try again`;
}
