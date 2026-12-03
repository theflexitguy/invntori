"use client";

import { Group, GroupRow, SectionHeader } from "@/components/ui/ios";
import type { MenuSection } from "./nav";

/** Grouped list of navigation rows, shared by the Admin and Manage tabs. */
export function MenuSections({ sections }: { sections: MenuSection[] }) {
  return (
    <div className="space-y-7 mt-6">
      {sections.map((section) => (
        <section key={section.label}>
          <SectionHeader>{section.label}</SectionHeader>
          <Group>
            {section.items.map((item, i) => (
              <GroupRow
                key={item.href}
                href={item.href}
                Icon={item.Icon}
                label={item.label}
                last={i === section.items.length - 1}
              />
            ))}
          </Group>
        </section>
      ))}
    </div>
  );
}
