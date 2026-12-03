import { describe, expect, it, vi } from "vitest";
import { provisionEmployee, recordsFailureMessage } from "@/lib/employee-provisioning";
import { importEmployeeRow, summarizeEmployeeImport, type EmployeeImportResult } from "@/lib/bulk-import";

function account(over: { removeFails?: boolean } = {}) {
  const remove = vi.fn(async () => {
    if (over.removeFails) throw new Error("network");
  });
  const release = vi.fn(async () => undefined);
  return { handle: { uid: "uid-1", remove, release }, remove, release };
}

describe("provisionEmployee", () => {
  it("keeps the account when the records are written", async () => {
    const { handle, remove, release } = account();
    expect(await provisionEmployee({ createAccount: async () => handle, writeRecords: async () => undefined })).toEqual({ ok: true, uid: "uid-1" });
    expect(remove).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it("deletes the new account when the records fail, so a retry is not blocked", async () => {
    const { handle, remove, release } = account();
    const result = await provisionEmployee({
      createAccount: async () => handle,
      writeRecords: async () => Promise.reject(new Error("permission-denied")),
    });
    expect(result).toMatchObject({ ok: false, stage: "records" });
    expect(result).not.toHaveProperty("orphanedUid");
    expect(remove).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it("reports the uid when the account cannot be deleted either", async () => {
    const { handle, release } = account({ removeFails: true });
    const result = await provisionEmployee({
      createAccount: async () => handle,
      writeRecords: async () => Promise.reject(new Error("permission-denied")),
    });
    expect(result).toMatchObject({ ok: false, stage: "records", orphanedUid: "uid-1" });
    expect(release).toHaveBeenCalledOnce();
    if (!result.ok && result.stage === "records") {
      expect(recordsFailureMessage(result)).toMatch(/uid uid-1\) could not be removed/);
    }
  });

  it("writes nothing when the account cannot be created", async () => {
    const writeRecords = vi.fn();
    const result = await provisionEmployee({ createAccount: async () => Promise.reject(new Error("quota")), writeRecords });
    expect(result).toMatchObject({ ok: false, stage: "account" });
    expect(writeRecords).not.toHaveBeenCalled();
  });
});

describe("importEmployeeRow", () => {
  const steps = (over: { write?: () => Promise<void>; send?: () => Promise<void>; create?: () => Promise<never> } = {}) => {
    const { handle, remove } = account();
    return {
      remove,
      steps: {
        createAccount: over.create ?? (async () => handle),
        writeRecords: over.write ?? (async () => undefined),
        sendPasswordSetup: vi.fn(over.send ?? (async () => undefined)),
      },
    };
  };

  it("only reports the password email as sent when it was", async () => {
    const ok = steps();
    expect(await importEmployeeRow("a@x.com", ok.steps)).toEqual({ email: "a@x.com", added: true, passwordEmailSent: true });
    const failing = steps({ send: async () => Promise.reject(new Error("auth/too-many-requests")) });
    expect(await importEmployeeRow("b@x.com", failing.steps)).toEqual({ email: "b@x.com", added: true, passwordEmailSent: false });
  });

  it("does not add the row, or email anyone, when the records fail; the account is removed", async () => {
    const failing = steps({ write: async () => Promise.reject(new Error("permission-denied")) });
    const result = await importEmployeeRow("a@x.com", failing.steps);
    expect(result).toMatchObject({ added: false });
    expect(result.added === false && result.reason).toMatch(/permission-denied.*removed, so it is safe to try again/);
    expect(failing.remove).toHaveBeenCalledOnce();
    expect(failing.steps.sendPasswordSetup).not.toHaveBeenCalled();
  });

  it("explains an email that already has a sign-in account", async () => {
    const taken = steps({ create: async () => Promise.reject(Object.assign(new Error("x"), { code: "auth/email-already-in-use" })) });
    const result = await importEmployeeRow("a@x.com", taken.steps);
    expect(result.added === false && result.reason).toMatch(/already exists/);
  });
});

describe("summarizeEmployeeImport", () => {
  const added = (email: string, passwordEmailSent = true): EmployeeImportResult => ({ email, added: true, passwordEmailSent });

  it("says an email was sent to each only when every email went out", () => {
    expect(summarizeEmployeeImport([added("a@x"), added("b@x")])).toEqual({
      result: "2 employees added. A password-setup email was sent to each.",
      error: null,
    });
  });

  it("names the employees whose password email failed", () => {
    const summary = summarizeEmployeeImport([added("a@x"), added("b@x", false)]);
    expect(summary.result).toBe("2 employees added. A password-setup email was sent to 1 of them.");
    expect(summary.error).toMatch(/could not be sent to b@x\. They were added/);
  });

  it("does not claim any email went out when none did", () => {
    expect(summarizeEmployeeImport([added("a@x", false)]).result).toBe("1 employee added. No password-setup emails could be sent.");
  });

  it("lists rows that were not added", () => {
    const summary = summarizeEmployeeImport([{ email: "c@x", added: false, reason: "nope" }]);
    expect(summary).toEqual({ result: null, error: "1 not added — c@x: nope." });
  });
});
