"use client";

import { useEffect, useState } from "react";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { readNotificationPreferences, DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from "@/lib/employee-records";
import { Spinner } from "@/components/ui/Spinner";
import { Group, LargeTitle, SectionHeader, SelectRow, Switch, fieldCls } from "@/components/ui/ios";

const PREFERENCE_LABELS: { key: keyof NotificationPreferences; label: string }[] = [
  { key: "lowStock", label: "Low Stock Alerts" },
  { key: "reorderReminders", label: "Reorder Reminders" },
  { key: "purchaseOrders", label: "Purchase Order Updates" },
  { key: "inventoryRequests", label: "Employee Requests" },
  { key: "repairRequests", label: "Equipment Repair Requests" },
  { key: "repairUpdates", label: "Repair Request Updates" },
  { key: "assetAssignments", label: "Equipment & Fleet Assignments" },
];

interface DeviceSettings {
  thresholdType: "0" | "1" | "2";
  thresholdPct: number;
  thresholdAmt: number;
  quietEnabled: boolean;
  quietStart: string;
  quietEnd: string;
}

const DEVICE_KEY = "invntori.notificationDeviceSettings";
const DEFAULT_DEVICE: DeviceSettings = {
  thresholdType: "0",
  thresholdPct: 25,
  thresholdAmt: 50,
  quietEnabled: false,
  quietStart: "22:00",
  quietEnd: "07:00",
};

function readDeviceSettings(): DeviceSettings {
  try {
    const raw = window.localStorage.getItem(DEVICE_KEY);
    return raw ? { ...DEFAULT_DEVICE, ...(JSON.parse(raw) as Partial<DeviceSettings>) } : DEFAULT_DEVICE;
  } catch {
    return DEFAULT_DEVICE;
  }
}

/**
 * iOS NotificationSettingsView. Category toggles are saved to the employee
 * record (notificationPreferences) that the push functions read; threshold
 * and quiet hours are per-device in iOS, so they stay in this browser.
 */
export default function NotificationSettingsPage() {
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<NotificationPreferences>({ ...DEFAULT_NOTIFICATION_PREFERENCES });
  const [device, setDevice] = useState<DeviceSettings>(DEFAULT_DEVICE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    setDevice(readDeviceSettings());
  }, []);

  useEffect(() => {
    if (!user?.companyID || !user.employeeDocID) return;
    getDoc(doc(db, "companies", user.companyID, "Employees", user.employeeDocID))
      .then((snap) => setPrefs(readNotificationPreferences(snap.get("notificationPreferences"))))
      .catch(() => setError("Failed to load your notification settings."))
      .finally(() => setLoading(false));
  }, [user]);

  async function toggle(key: keyof NotificationPreferences, value: boolean) {
    if (!user?.companyID || !user.employeeDocID) return;
    const previous = prefs;
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    setError(null);
    try {
      await setDoc(doc(db, "companies", user.companyID, "Employees", user.employeeDocID), { notificationPreferences: next }, { merge: true });
      setSavedAt(Date.now());
    } catch {
      setPrefs(previous);
      setError("Failed to save. Please try again.");
    }
  }

  function updateDevice(patch: Partial<DeviceSettings>) {
    setDevice((prev) => {
      const next = { ...prev, ...patch };
      try {
        window.localStorage.setItem(DEVICE_KEY, JSON.stringify(next));
      } catch {
        // Private browsing can block storage; the in-memory value still applies for this visit.
      }
      return next;
    });
  }

  if (loading && user?.employeeDocID) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} />
      </div>
    );
  }

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full max-w-2xl">
      <LargeTitle title="Notification Settings" />
      {error && <p className="text-[15px] text-[#FF453A] mb-3">{error}</p>}
      {savedAt && !error && <p className="text-[13px] text-[#30D158] mb-3">Saved</p>}

      <SectionHeader tone="secondary">Preferences</SectionHeader>
      <Group className="mb-6">
        {PREFERENCE_LABELS.map(({ key, label }, i) => (
          <div key={key} className="pl-4">
            <div className={`pr-4 py-2.5 flex items-center justify-between gap-3 ${i === PREFERENCE_LABELS.length - 1 ? "" : "border-b border-[#38383A]/70"}`}>
              <span className="text-[17px] text-white">{label}</span>
              <Switch checked={prefs[key]} onChange={(v) => toggle(key, v)} label={label} />
            </div>
          </div>
        ))}
      </Group>

      <SectionHeader tone="secondary">Threshold Settings</SectionHeader>
      <Group className="p-4 mb-1 space-y-3">
        <SelectRow
          label="Alert When Stock Below"
          value={device.thresholdType}
          onChange={(v) => updateDevice({ thresholdType: v as DeviceSettings["thresholdType"] })}
          options={[
            { value: "0", label: "Reorder Point" },
            { value: "1", label: "Custom %" },
            { value: "2", label: "Custom Amount" },
          ]}
        />
        {device.thresholdType === "1" && (
          <label className="flex items-center justify-between gap-3">
            <span className="text-[17px] text-white">Threshold (%)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={device.thresholdPct}
              onChange={(e) => updateDevice({ thresholdPct: Number(e.target.value) || 0 })}
              className={`${fieldCls} w-28 text-right`}
            />
          </label>
        )}
        {device.thresholdType === "2" && (
          <label className="flex items-center justify-between gap-3">
            <span className="text-[17px] text-white">Threshold</span>
            <input
              type="number"
              min={0}
              value={device.thresholdAmt}
              onChange={(e) => updateDevice({ thresholdAmt: Number(e.target.value) || 0 })}
              className={`${fieldCls} w-28 text-right`}
            />
          </label>
        )}
      </Group>
      <p className="text-[13px] text-[rgba(235,235,245,0.6)] px-4 mb-6">Threshold and quiet hours apply to this browser only, like the iOS app.</p>

      <SectionHeader tone="secondary">Quiet Hours</SectionHeader>
      <Group className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[17px] text-white">Enable Quiet Hours</span>
          <Switch checked={device.quietEnabled} onChange={(v) => updateDevice({ quietEnabled: v })} label="Enable Quiet Hours" />
        </div>
        {device.quietEnabled && (
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[13px] text-[rgba(235,235,245,0.6)]">Start Time</span>
              <input type="time" value={device.quietStart} onChange={(e) => updateDevice({ quietStart: e.target.value })} className={fieldCls} />
            </label>
            <label className="block">
              <span className="text-[13px] text-[rgba(235,235,245,0.6)]">End Time</span>
              <input type="time" value={device.quietEnd} onChange={(e) => updateDevice({ quietEnd: e.target.value })} className={fieldCls} />
            </label>
          </div>
        )}
      </Group>
    </div>
  );
}
