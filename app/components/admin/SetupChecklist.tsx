import type { ChecklistStep } from "../../lib/admin-presentation";

export function SetupChecklist({ steps }: { steps: ChecklistStep[] }) {
  return (
    <s-section heading="Setup checklist">
      <s-stack gap="base">
        {steps.map((step) => (
          <s-stack key={step.id} gap="small">
            <s-paragraph>{step.title}</s-paragraph>
            <s-link href={step.href}>{step.linkLabel}</s-link>
            {step.observation && <s-paragraph>{step.observation}</s-paragraph>}
          </s-stack>
        ))}
      </s-stack>
    </s-section>
  );
}
