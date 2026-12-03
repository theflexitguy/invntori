"use client";

import { useState } from "react";
import { getAuth, sendPasswordResetEmail } from "firebase/auth";
import { Sheet } from "@/components/ui/Sheet";
import { CardSection, Switch } from "@/components/ui/ios";
import {
  PersonIcon, PersonGroupIcon, PeopleIcon, EnvelopeIcon, BuildingIcon,
  FieldsIcon, LinkIcon, SlidersIcon, CheckCircleIcon, CircleIcon,
} from "@/components/layout/nav";
import { MANAGE_PERMISSIONS, PERMISSION_GROUPS, can, parseManagePermissions, type PermissionSubject } from "@/lib/permissions";
import type { EmployeeForm } from "@/lib/employee-records";
import type { Employee, Office } from "@/lib/types";

const inputCls =
  "flex-1 min-w-0 bg-[#000000] rounded-[8px] px-3 py-2 text-[17px] text-white placeholder-[rgba(235,235,245,0.3)] focus:outline-none focus:ring-1 focus:ring-[#0A84FF]";

/**
 * Add and Edit Employee, mirroring the native sheets. Delete permissions only
 * appear when editing, as on iOS; the admin toggle and FieldRoutes link are
 * admin-only.
 */
export function EditEmployeeSheet({
  mode = "edit",
  employee,
  offices,
  editor,
  lockOwnRole = false,
  onSave,
  onClose,
}: {
  mode?: "add" | "edit";
  employee?: Employee;
  offices: Office[];
  editor: PermissionSubject;
  /** A non-admin editing themselves: role and permissions are shown but cannot be changed. */
  lockOwnRole?: boolean;
  onSave: (form: EmployeeForm, password?: string) => Promise<void>;
  onClose: () => void;
}) {
  const isAdd = mode === "add";
  const canGrantAdmin = can(editor, "employees.grantAdmin");
  const canLinkFieldRoutes = can(editor, "employees.linkFieldRoutes");

  const [name, setName] = useState(employee?.name ?? "");
  const [email, setEmail] = useState(employee?.email ?? "");
  const [password, setPassword] = useState("");
  const [isAdmin, setIsAdmin] = useState(!!employee?.isAdmin);
  const [isManager, setIsManager] = useState(!!employee?.isManager);
  const [officeIDs, setOfficeIDs] = useState<string[]>(employee?.officeIDs ?? []);
  const [frID, setFrID] = useState(
    employee?.fieldroutesEmployeeID != null ? String(employee.fieldroutesEmployeeID) : ""
  );
  const [permissions, setPermissions] = useState<Set<string>>(
    new Set(parseManagePermissions(employee))
  );
  const [fields, setFields] = useState<{ key: string; value: string }[]>(
    Object.entries(employee?.customFields ?? {}).map(([key, value]) => ({ key, value }))
  );
  const [saving, setSaving] = useState(false);
  const [resetState, setResetState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");

  const groups = PERMISSION_GROUPS.filter((g) => !(isAdd && g === "Delete Permissions"));

  function toggleOffice(id: string) {
    setOfficeIDs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function togglePermission(key: string) {
    if (lockOwnRole) return;
    setPermissions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function setAdmin(v: boolean) {
    setIsAdmin(v);
    if (v) setIsManager(false);
  }

  function setManager(v: boolean) {
    if (lockOwnRole) return;
    setIsManager(v);
    if (v) setIsAdmin(false);
  }

  async function handleSave() {
    if (!name.trim()) return setError("Name is required.");
    if (isAdd && !email.trim()) return setError("Email is required.");
    if (isAdd && password.length < 6) return setError("Password must be at least 6 characters.");
    setSaving(true);
    setError("");
    try {
      const customFields: Record<string, string> = {};
      for (const { key, value } of fields) {
        if (key.trim()) customFields[key.trim()] = value.trim();
      }
      const parsedFr = parseInt(frID, 10);
      await onSave(
        {
          name: name.trim(),
          email: email.trim(),
          isAdmin,
          isManager: isAdmin ? false : isManager,
          officeIDs,
          managePermissions: Array.from(permissions),
          customFields,
          fieldroutesEmployeeID: !isNaN(parsedFr) && parsedFr >= 0 ? parsedFr : null,
        },
        isAdd ? password : undefined
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }

  async function handleResetPassword() {
    const target = email.trim();
    if (!target) return;
    setResetState("sending");
    try {
      await sendPasswordResetEmail(getAuth(), target);
      setResetState("sent");
    } catch {
      setResetState("error");
    }
  }

  return (
    <Sheet size="lg" onClose={onClose}>
      <div className="sticky top-0 z-10 -mx-5 sm:-mx-6 px-5 sm:px-6 pt-1 pb-3 bg-[#1C1C1E] flex items-center justify-between gap-3">
        <button
          onClick={onClose}
          className="bg-[#2C2C2E] rounded-full px-4 py-2 text-[15px] font-medium text-[#FF453A] active:opacity-70 transition-opacity"
        >
          Cancel
        </button>
        <button
          onClick={handleSave}
          disabled={saving || !name.trim()}
          className="bg-[#2C2C2E] rounded-full px-4 py-2 text-[15px] font-semibold text-white active:opacity-70 transition-opacity disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>

      <h2 className="ios-large-title text-white mb-4">{isAdd ? "Add Employee" : "Edit Employee"}</h2>

      <div className="space-y-4">
        <CardSection tone="elevated" Icon={PersonIcon} title="Employee Info">
          <div className="space-y-2.5">
            <div className="flex items-center gap-3">
              <PersonIcon className="w-[19px] h-[19px] text-white shrink-0" />
              <label className="text-[17px] text-white shrink-0">Name:</label>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <div className="flex items-center gap-3">
              <EnvelopeIcon className="w-[19px] h-[19px] text-white shrink-0" />
              <label className="text-[17px] text-white shrink-0">Email:</label>
              <input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                className={inputCls}
              />
            </div>
            {isAdd && (
              <div className="flex items-center gap-3">
                <span className="w-[19px] shrink-0" />
                <label className="text-[17px] text-white shrink-0">Password:</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  className={inputCls}
                />
              </div>
            )}
            {canGrantAdmin && (
              <div className="flex items-center gap-3 pt-1">
                <PersonGroupIcon className="w-[19px] h-[19px] text-[#BF5AF2] shrink-0" />
                <span className="text-[17px] text-white flex-1 min-w-0">Admin (Full Access)</span>
                <Switch checked={isAdmin} onChange={setAdmin} label="Admin" />
              </div>
            )}
            {!isAdmin && (
              <div className={`flex items-center gap-3 ${lockOwnRole ? "opacity-50" : ""}`}>
                <PeopleIcon className="w-[19px] h-[19px] text-[#30D158] shrink-0" />
                <span className="text-[17px] text-white flex-1 min-w-0">Manager (Custom Access)</span>
                <Switch checked={isManager} onChange={setManager} label="Manager" />
              </div>
            )}
            {lockOwnRole && (
              <p className="text-[13px] text-[rgba(235,235,245,0.6)] leading-snug">
                Only an admin can change your own role and permissions.
              </p>
            )}
          </div>
        </CardSection>

        <CardSection tone="elevated" Icon={BuildingIcon} title="Office Assignment">
          {offices.length === 0 ? (
            <p className="text-[15px] text-[rgba(235,235,245,0.3)] py-1">No offices configured.</p>
          ) : (
            <div className="space-y-1">
              {offices.map((o) => {
                const on = officeIDs.includes(o.id!);
                return (
                  <button
                    key={o.id}
                    onClick={() => toggleOffice(o.id!)}
                    className="w-full flex items-center gap-3 py-2 text-left"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: o.colorHex ?? "#0A84FF" }}
                    />
                    <span className="flex-1 min-w-0 text-[17px] text-white break-words">{o.name}</span>
                    {on ? (
                      <CheckCircleIcon className="w-[22px] h-[22px] text-[#0A84FF] shrink-0" />
                    ) : (
                      <CircleIcon className="w-[22px] h-[22px] text-[rgba(235,235,245,0.3)] shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </CardSection>

        {canLinkFieldRoutes && (
          <CardSection tone="elevated" Icon={LinkIcon} title="FieldRoutes Integration">
            <div className="flex items-center gap-3">
              <span className="text-[17px] text-[rgba(235,235,245,0.6)] shrink-0">#</span>
              <label className="text-[17px] text-[rgba(235,235,245,0.6)] shrink-0">Employee ID:</label>
              <input
                value={frID}
                onChange={(e) => setFrID(e.target.value)}
                inputMode="numeric"
                placeholder="—"
                className={inputCls}
              />
            </div>
            <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-2 leading-snug">
              Links this employee to their FieldRoutes account for inventory auditing.
            </p>
          </CardSection>
        )}

        {!isAdmin && isManager && (
          <CardSection tone="elevated" Icon={SlidersIcon} title="Manager Permissions">
            <div className="space-y-4">
              {groups.map((group) => (
                <div key={group}>
                  <p className="text-[13px] font-semibold uppercase tracking-wide text-[rgba(235,235,245,0.6)] mb-1">
                    {group}
                  </p>
                  {MANAGE_PERMISSIONS.filter((p) => p.group === group).map((p) => (
                    <button
                      key={p.key}
                      onClick={() => togglePermission(p.key)}
                      disabled={lockOwnRole}
                      className="w-full flex items-center gap-3 py-2 text-left disabled:opacity-50"
                    >
                      <span className="flex-1 min-w-0 text-[17px] text-white">{p.label}</span>
                      {permissions.has(p.key) ? (
                        <CheckCircleIcon className="w-[22px] h-[22px] text-[#0A84FF] shrink-0" />
                      ) : (
                        <CircleIcon className="w-[22px] h-[22px] text-[rgba(235,235,245,0.3)] shrink-0" />
                      )}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </CardSection>
        )}

        <CardSection tone="elevated"
          Icon={FieldsIcon}
          title="Custom Fields"
          action={
            <button
              onClick={() => setFields((prev) => [...prev, { key: "", value: "" }])}
              aria-label="Add custom field"
              className="w-6 h-6 rounded-full bg-[#30D158] text-black flex items-center justify-center active:opacity-70 transition-opacity"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M12 4v16m8-8H4" />
              </svg>
            </button>
          }
        >
          {fields.length === 0 ? (
            <p className="text-[15px] text-[rgba(235,235,245,0.3)] py-1">No custom fields.</p>
          ) : (
            <div className="space-y-2">
              {fields.map((f, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    value={f.key}
                    onChange={(e) =>
                      setFields((prev) => prev.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                    }
                    placeholder="Field name"
                    className={inputCls}
                  />
                  <input
                    value={f.value}
                    onChange={(e) =>
                      setFields((prev) => prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                    }
                    placeholder="Value"
                    className={inputCls}
                  />
                  <button
                    onClick={() => setFields((prev) => prev.filter((_, j) => j !== i))}
                    aria-label="Remove field"
                    className="p-2 -mr-1 rounded-lg text-[rgba(235,235,245,0.3)] active:bg-white/5 shrink-0"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}
        </CardSection>

        {error && <p className="text-[#FF453A] text-[15px]">{error}</p>}

        {!isAdd && (
          <button
            onClick={handleResetPassword}
            disabled={!email.trim() || resetState === "sending" || resetState === "sent"}
            className="text-[17px] text-[#FF453A] py-2 disabled:opacity-50"
          >
            {resetState === "sent"
              ? "Password reset email sent"
              : resetState === "sending"
                ? "Sending…"
                : resetState === "error"
                  ? "Couldn't send — try again"
                  : "Reset Password"}
          </button>
        )}
      </div>
    </Sheet>
  );
}
