import type { ReactNode } from "react";

export function AnnotatedSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <s-section>
      <s-query-container>
        <s-grid
          gridTemplateColumns="@container (inline-size > 600px) 'minmax(12rem, 1fr) minmax(0, 2fr)', 1fr"
          gap="large"
        >
          <s-stack gap="small">
            <s-heading>{title}</s-heading>
            {description ? <s-paragraph>{description}</s-paragraph> : null}
          </s-stack>
          <s-stack gap="base">{children}</s-stack>
        </s-grid>
      </s-query-container>
    </s-section>
  );
}

export function SettingWarning({
  damaged,
  setting,
}: {
  damaged: boolean;
  setting: string;
}) {
  if (!damaged) return null;
  return (
    <s-banner tone="warning">
      {setting} is damaged. Repair or replace the value.
    </s-banner>
  );
}
